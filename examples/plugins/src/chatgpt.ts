import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { Entry } from './protocol'

const conversationFile = /^conversations(?:[-_]\d+)?\.json$/i
const conversationId = /^[A-Za-z0-9_-]+$/
type Row = any

export async function exportFiles(input: string): Promise<string[]> {
  const path = resolve(input.trim().replace(/^"(.*)"$/, '$1'))
  const info = await stat(path)
  const files = info.isDirectory()
    ? (await readdir(path, {withFileTypes:true})).filter(x=>x.isFile() && conversationFile.test(x.name)).map(x=>join(path,x.name)).sort()
    : info.isFile() && conversationFile.test(basename(path)) ? [path] : []
  if (!files.length) throw Error('请选择解压后的 ChatGPT 导出文件夹，或 conversations.json / conversations-数字.json。')
  return files
}
async function load(file: string): Promise<Row[]> {
  const raw = JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
  const rows = Array.isArray(raw) ? raw : raw?.conversations
  if (!Array.isArray(rows)) throw Error('无法识别导出文件格式：'+basename(file))
  return rows
}
const idOf = (row:Row) => row?.conversation_id || row?.id
export async function chatgptEntries(input: string): Promise<Entry[]> {
  const out = new Map<string,Entry>()
  for (const file of await exportFiles(input)) {
    for (const row of await load(file)) {
      const id = idOf(row)
      if (typeof id !== 'string' || !conversationId.test(id)) continue
      const group = typeof row.project_name === 'string' && row.project_name.trim() ? 'ChatGPT · '+row.project_name : 'ChatGPT 对话'
      const key = JSON.stringify(['chatgpt',id])
      out.set(key, {key, group, path:'', workspaceId:'', agent:'chatgpt', id, title:typeof row.title==='string' && row.title.trim()?row.title:'未命名对话', exportFile:file})
    }
  }
  return [...out.values()]
}
function content(message:Row): string {
  if (typeof message?.content?.text === 'string') return message.content.text
  return Array.isArray(message?.content?.parts) ? message.content.parts.map((p:Row)=>typeof p==='string'?p:typeof p?.text==='string'?p.text:'').filter(Boolean).join('\n') : ''
}
export function transcript(row: Row): string {
  const mapping = row?.mapping
  if (!mapping || typeof mapping!=='object') return ''
  let current = typeof row.current_node==='string' && mapping[row.current_node] ? row.current_node : ''
  if (!current) current=Object.keys(mapping).filter(k=>!mapping[k]?.children?.length).sort((a,b)=>(mapping[b]?.message?.create_time||0)-(mapping[a]?.message?.create_time||0))[0]||''
  const branch:Row[]=[]
  const visited=new Set<string>()
  while(current && mapping[current] && !visited.has(current)) {
    visited.add(current)
    const node=mapping[current]
    branch.push(node.message)
    current=typeof node.parent==='string'?node.parent:''
  }
  return branch.reverse().map(msg=> {
    const role=msg?.author?.role
    if (!['user','assistant'].includes(role) || msg?.metadata?.is_visually_hidden_from_conversation) return ''
    const body=content(msg).trim()
    return body ? (role==='user'?'用户':'ChatGPT')+'\n'+body : ''
  }).filter(Boolean).join('\n\n---\n\n')
}
export async function readChatgpt(entry: Entry): Promise<string> {
  if (!entry.exportFile) throw Error('未找到原始导出文件，请重新导入。')
  const row=(await load(entry.exportFile)).find(r=>idOf(r)===entry.id)
  if (!row) throw Error('该对话已不在原始导出文件中，请刷新来源。')
  return transcript(row) || '此对话没有可读取的文本消息。'
}
