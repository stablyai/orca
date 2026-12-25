import { watch } from 'node:fs'
import { join } from 'node:path'
import { activity, automation, pause, board, prompt, publish, setPrompt } from './knowledge.mjs'
import { readNote, saveNote, searchNotes } from './notes.mjs'
import root from './root.mjs'

let watcher
let timer
export function deactivate() {
  clearTimeout(timer)
  watcher?.close()
}

export default async function activate(orca) {
  await prompt(root)
  try {
    watcher = watch(join(root, '.knowledge'), { persistent: false }, (_, file) => {
      if (file?.endsWith('.lock')) {
        return
      }
      clearTimeout(timer)
      timer = setTimeout(() => orca.panels.post('knowledge.changed', {}), 200)
    })
    watcher.on('error', deactivate)
  } catch {
    // Manual refresh still works on volumes without file notifications.
  }
  const handlers = {
    overview: async ({ before }) => ({
      fixed: await prompt(root),
      automation: await automation(root),
      ...(await board(root, before)),
      events: (await activity(root)).events
    }),
    pause: (args) => pause(root, args),
    prompt: (args) => setPrompt(root, args),
    publish: (args) => publish(root, args, '我'),
    search: ({ query, after }) => searchNotes(root, { query, after }),
    read: ({ id }) => readNote(root, id),
    save: (args) => saveNote(root, args)
  }
  for (const [name, handler] of Object.entries(handlers)) {
    orca.panels.handle(`knowledge.${name}`, async (args) => {
      try {
        return { data: await handler(args) }
      } catch (error) {
        if (error.conflict) {
          return { error: '内容已更新。请复制草稿，重新打开最新版本后合并。' }
        }
        if (error.code === 'ENOENT') {
          return { error: '找不到引用的笔记，请核对笔记 ID。' }
        }
        if (error.code === 'EEXIST') {
          return { error: '正在写入，请稍后重试。' }
        }
        return { error: error.code ? '无法访问文件，请检查目录权限。' : error.message }
      }
    })
  }
}
