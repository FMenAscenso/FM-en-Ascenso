const fmSources = ['/', ...['primera-nacional','primera-b','primera-c','promocional-amateur','federal-a','regional-amateur'].map((name,i)=>'/categoria/'+name+'/'+(i+1))]
const fmHost = 'https://www.soloascenso.com.ar'

function fmNewsTitle(title){
  const norm=title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  const tags=[['Alta',/bienvenid|refuerz|incorpor|caras? nuevas?|fichaj|se suma|llego|regres|se incorpor|nuevo dt|volvio|contratacion|firmo/],['Baja',/\bbajas?\b|salida|se fue|desvincul|no (?:seguira|continuara|sigue)|despid|rescin|dejo el club|se va\b/],['Renovación',/renov|continuidad|(?<!no )\b(?:seguira|continuara)\b/],['Préstamo',/presta[m]|cesion|cedido/],['Versión',/sondeo|interes|negocia|podria|van por|en la mira/]].filter(([,re])=>re.test(norm)).map(([tag])=>tag)
return tags.join(' · ')
}
function fmNews(html){
 const titles=new Map()
 let valid=0
 for(const [,href,body] of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)){
  let url
  try{url=new URL(href,fmHost)}catch{continue}
  const match=url.pathname.match(/^\/notas\/([\w-]+)\/[\w-]+\/(\d+)\/?$/)
  if(!['www.soloascenso.com.ar','soloascenso.com.ar'].includes(url.hostname)||!match)continue
  const title=body.replace(/<[^>]*>/g,' ').replace(/&(?:amp|nbsp|quot|#39|[aeiou]acute|ntilde);/gi,k=>({'&amp;':'&','&nbsp;':' ','&quot;':'"','&#39;':"'",'&ntilde;':'ñ'}[k]||k[1].normalize('NFD').concat('\u0301').normalize('NFC'))).replace(/\s+/g,' ').trim().slice(0,260)
  if(title.length<7)continue
  valid++
  const tags=fmNewsTitle(title).split(" · ").filter(Boolean)
  if(tags.length) titles.set(match[2],{id:match[2],club:match[1].replaceAll('-',' '),title,tags:tags.join(' · '),link:fmHost+url.pathname})
 }
 if(!valid) throw Error('Sin titulares reconocibles')
 return [...titles.values()]
}


const fs=require('node:fs')
const accounts=JSON.parse(fs.readFileSync('monitor-publico/cuentas.json','utf8'))
const file='monitor-publico/noticias.json'
const prev=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{news:[]}
const archive=new Map(prev.news.map(n=>[n.id,n]))
const checked=new Set(prev.checked||[])
const checks={}
const now=Date.now()
const clean=s=>s.replace(/<[^>]+>/g,' ').replaceAll('&amp;','&').replaceAll('&quot;','"').replaceAll('&#39;',"'").replace(/\s+/g,' ').trim()
async function get(url){
 const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(11000)})
 if(!res.ok)throw Error('HTTP '+res.status)
 const content=await res.text()
 if(content.length>4000000)throw Error('tamaño')
 return content
}
function put(item){
 const old=archive.get(item.id)
 archive.set(item.id,{...item,detected:old?.detected||now})
}
function socialFromNote(html,item){
 let count=0
 for(const [block] of html.matchAll(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/gi)){
  const ig=block.match(/https:\/\/(?:www\.)?instagram\.com\/(?:[\w.]+\/)?(p|reel)\/([\w-]+)/i)
  const tw=block.match(/https:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w+)\/status\/(\d+)/i)
  const author=clean(block).match(/(?:compartida (?:por|de)|shared by)[^@]{0,140}@([\w.]+)/i)?.[1]?.toLowerCase()
  const a=accounts.find(c=>ig&&author&&c.instagram===author||tw&&c.x&&c.x.toLowerCase()===tw[1].toLowerCase())
  if(!a) continue
  const isIG=ig&&author===a.instagram
  const source=isIG?'Instagram':'X'
  const link=isIG?'https://www.instagram.com/'+ig[1]+'/'+ig[2]+'/':'https://x.com/'+a.x+'/status/'+tw[2]
  put({source,id:source+':'+(isIG?ig:tw)[2],club:a.club,link,title:'Publicación citada en «'+item.title+'»',tags:item.tags})
  count++
 }
 return count
}
function youtube(xml,account){
 if(!xml.includes('<feed')||!xml.includes(account.youtube))throw Error('Feed no válido')
 let count=0
 for(const [e] of xml.matchAll(/<entry>[\s\S]*?<\/entry>/g)){
  const video=e.match(/<yt:videoId>([\w-]{11})<\/yt:videoId>/)?.[1]
  const published=Date.parse(e.match(/<published>([^<]+)/)?.[1])
  const title=clean(e.match(/<title>([\s\S]*?)<\/title>/)?.[1]||'').slice(0,210)
  if(!video||!(published>=now-45*86400000)||!title||!e.includes('<yt:channelId>'+account.youtube+'</yt:channelId>'))continue
  const tags=fmNewsTitle(title)
  if(!tags||/\b(?:programa|radio|en vivo|resumen)\b/i.test(title)&&!/refuerz|fichaj|renovaci|contrato/i.test(title))continue
  put({source:'YouTube',id:'yt:'+video,club:account.club,title,tags,link:'https://www.youtube.com/watch?v='+video})
  count++
 }
 return count
}
async function poll(key,url,parse){
 try{checks[key]=parse(await get(url))}catch(e){checks[key]=null; console.warn(key,e.message)}
}

const market=prev.market||{}
function readMarket(html,path){
 const lines=html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'').replace(/<\/(?:div|p|li|h[1-6]|td|section)>|<br\b[^>]*>/gi,'\n').split('\n').map(x=>clean(x).replace(/&nbsp;/g,' ').trim()).filter(Boolean)
 const groups=new Map()
 let club=''
 for(let i=1;i<lines.length;i++){
  const label=lines[i].match(/^(ALTAS|BAJAS)\s*:\s*(.*)$/i)
  if(!label)continue
  const tags=label[1].toUpperCase()==='ALTAS'?'Alta':'Baja'
  if(tags==='Alta')club=lines[i-1]
  if(!club||club.length>85||/^(?:ALTAS|BAJAS)\s*:/i.test(club))continue
  let value=label[2]
  if(!value&&lines[i+1]&&!/^(?:ALTAS|BAJAS)\s*:/i.test(lines[i+1])&&/[.,)]$/.test(lines[i+1]))value=lines[i+1]
  let depth=0,part=''
  for(const c of value.replace(/\.$/,'')+','){
   if(c==='(')depth++
   if(c===')')depth=Math.max(0,depth-1)
   if(c!==','||depth){part+=c;continue}
   const title=part.trim();part=''
   if(title.length<4||title.length>180||/^(?:sin |no hay|ningun|a confirmar)/i.test(title))continue
   const id='market:'+path.split('/').pop()+':'+[club,tags,title].join(':').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\w:]+/g,'-')
   groups.set(id,{id,source:'Solo Ascenso',title,club,tags,link:fmHost+path})
  }
 }
 if(groups.size<3)throw Error('Listado sin estructura reconocida')
 const seen=new Set(market[path]||[])
 if(seen.size)for(const [id,item] of groups)if(!seen.has(id))put(item)
 market[path]=[...new Set([...seen,...groups.keys()])].slice(-4000)
 return groups.size
}
async function run(){
 for(const path of fmSources.slice(1,6)){
  const url=path.replace('/categoria/','/mercado-de-pases/2027/')
  await poll(url,fmHost+url,html=>readMarket(html,url))
 }
 for(const path of fmSources) await poll(path,fmHost+path,html=>{
  const items=fmNews(html)
  for(const n of items)put({...n,source:'Solo Ascenso'})
  return items.length
 })
 const channels=accounts.filter(a=>a.youtube)
 for(let i=0;i<channels.length;i+=3)await Promise.all(channels.slice(i,i+3).map(a=>poll('YouTube · '+a.club,'https://www.youtube.com/feeds/videos.xml?channel_id='+a.youtube,xml=>youtube(xml,a))))
 const todo=[...archive.values()].filter(n=>/^\d+$/.test(n.id)&&!checked.has(n.id)&&/^https:\/\/www\.soloascenso\.com\.ar\/notas\/[\w-]+\/[\w-]+\/\d+\/?$/.test(n.link)).sort((a,b)=>b.detected-a.detected||Number(b.id)-Number(a.id)).slice(0,14)
 let failure=false,embedded=0
 for(const item of todo){
  try{
   const html=await get(item.link)
   if(!/<h1\b/i.test(html))throw Error('Sin nota')
   embedded+=socialFromNote(html,item)
   checked.add(item.id)
   await new Promise(r=>setTimeout(r,650))
  }catch{failure=true}
 }
 if(todo.length)checks['Instagram y X · citas en Solo Ascenso']=failure?null:embedded
 const news=[...archive.values()].sort((a,b)=>b.detected-a.detected).slice(0,1200)
 const data={market,updated:now,checks,accounts,news,checked:[...checked].slice(-1400)}
  fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n')
 if(!Object.values(checks).some(v=>v!==null))console.warn('Sin fuentes disponibles')
 console.log({checks,entries:news.length})
}
run().catch(e=>{console.error(e);process.exitCode=1})
