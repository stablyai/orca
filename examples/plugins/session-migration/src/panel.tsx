import { atom, read, set, plugin, Stack, Heading, Text, Button, Select, Checkbox, Input } from 'orca'
import type { Catalog, Entry } from './protocol'
const catalog=atom<Catalog>({entries:[],targets:[],notes:[]})
const imported=atom<Entry[]>([])
const selected=atom<string[]>([])
const target=atom('')
const query=atom('')
const message=atom('')
const busy=atom(false)
async function perform(fn:()=>Promise<void>) {
  if(read(busy)) return
  set(busy,true)
  try { await fn() } catch(e) { set(message,String(e)) } finally { set(busy,false) }
}
const refresh=()=>perform(async ()=>{
  set(imported,await plugin.request('saved'))
  const next=await plugin.request('scan')
  set(catalog,next)
  set(selected,[])
  set(message,'')
})
export function setup() { void refresh() }
function choose(keys:string[],checked:boolean) {
  const next=new Set(read(selected))
  for(const key of keys) { if(checked) next.add(key); else next.delete(key) }
  set(selected,[...next])
}
const migrate=()=>perform(async ()=>{
  const failures:string[]=[]
  let count=0
  for(const key of [...read(selected)]) {
    try {
      const row=await plugin.request('add',{key,target:read(target)})
      set(imported,[...read(imported).filter(x=>x.key!==key),row])
      choose([key],false)
      count++
    } catch(e) { failures.push((read(catalog).entries.find(x=>x.key===key)?.title || key)+'：'+String(e)) }
  }
  set(message,'已导入 '+count+' 项。'+failures.join('；'))
})
export default function Panel() {
  const data=read(catalog), chosen=read(selected), saved=read(imported)
  const done=new Set(saved.map(x=>x.key)), term=read(query).trim().toLowerCase()
  const groups=new Map<string,Entry[]>()
  for(const e of data.entries) {
    const key=JSON.stringify([e.group,e.path,e.workspaceId])
    groups.set(key,[...(groups.get(key)||[]),e])
  }
  return <Stack gap="md">
    <Heading>智能体迁移</Heading>
    <Text>勾选项目可导入整组会话。项目使用原目录，续聊时读取原智能体的本机记录。</Text>
    <Button disabled={read(busy)} onPress={refresh}>刷新来源</Button>
    {data.notes.map(n=><Text key={n}>{n}</Text>)}
    <Input label="搜索项目、智能体或会话" value={read(query)} onChange={v=>set(query,v)}/>
    {data.entries.some(e=>!e.path && !e.workspaceId) && <Select label="未关联会话的目标工作区" placeholder="选择工作区" options={data.targets.map(w=>({value:w.id,label:w.name}))} value={read(target)} onChange={v=>set(target,v)}/>}
    {[...groups].map(([key,all])=>{
      const rows=all.filter(e=>[e.title,e.agent,e.group,e.path].join(' ').toLowerCase().includes(term))
      if(!rows.length) return null
      const keys=all.filter(e=>!done.has(e.key)).map(e=>e.key)
      return <Stack key={key} gap="xs">
        <Checkbox label={all[0].group+' · 整组 '+all.length+' 项'} checked={keys.length ? keys.every(k=>chosen.includes(k)):true} disabled={!keys.length || read(busy)} onChange={v=>choose(keys,v)}/>
        {all[0].path && <Text muted>{all[0].path}</Text>}
        {rows.map(e=><Stack key={e.key} gap="xs"><Checkbox key={e.key} label={e.agent+' · '+e.title} checked={done.has(e.key)||chosen.includes(e.key)} disabled={done.has(e.key)||read(busy)} onChange={v=>choose([e.key],v)}/></Stack>)}
      </Stack>
    })}
    <Button disabled={!chosen.length || read(busy)} onPress={migrate}>导入所选（{chosen.length}）</Button>
    <Text>{read(busy)?'处理中…':read(message)}</Text>
    <Heading>已导入</Heading>
    {saved.map(e=><Stack key={e.key} gap="xs"><Text>{e.group} · {e.title}</Text>
      
      {e.id && <Button disabled={read(busy)} onPress={()=>perform(async ()=>{
        const started=await plugin.request('resume',{key:e.key})
        set(message,started?'已在工作区启动续聊':'未能启动会话')
      })}>继续对话</Button>}</Stack>)}
  </Stack>
}
