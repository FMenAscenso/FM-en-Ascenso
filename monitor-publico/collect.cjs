const fmSources = ['/', ...['primera-nacional','primera-b','primera-c','promocional-amateur','federal-a','regional-amateur'].map((name,i)=>'/categoria/'+name+'/'+(i+1))]
const fmHost = 'https://www.soloascenso.com.ar'
const fmHalfHour = 1800000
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
  if(!tags)continue
  put({source:'YouTube',id:'yt:'+video,club:account.club,title,tags,link:'https://www.youtube.com/watch?v='+video})
  count++
 }
 return count
}
async function poll(key,url,parse){
 try{checks[key]=parse(await get(url))}catch(e){checks[key]=null; console.warn(key,e.message)}
}
async function run(){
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
 const data={updated:now,checks,accounts,news,checked:[...checked].slice(-1400)}
 if(JSON.stringify({...data,updated:0})!==JSON.stringify({...prev,updated:0})||now-prev.updated>=6*3600000)
  fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n')
 if(!Object.values(checks).some(v=>v!==null))console.warn('Sin fuentes disponibles')
 console.log({checks,entries:news.length})
}
run().catch(e=>{console.error(e);process.exitCode=1})
