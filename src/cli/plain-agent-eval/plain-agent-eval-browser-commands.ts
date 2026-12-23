import { join } from 'node:path'
import { record, world, write, type Answer, type Flags } from './plain-agent-eval-state'

export function browser(command: string, flags: Flags): Answer | undefined {
  const page = world.page
  if (!page) {
    return undefined
  }
  const tab = { browserPageId: 'page_42', url: page.url, title: page.title }
  switch (command) {
    case 'tab create':
    case 'goto':
      write(command, Object.fromEntries(flags))
      return { browserPageId: 'page_42', tab }
    case 'tab list':
      return {
        tabs: [{ ...tab, browserPageId: 'page_7', title: 'Mail', url: 'http://localhost:9' }]
      }
    case 'tab current':
      return { tab }
    case 'snapshot':
      record({ kind: 'look', command, params: Object.fromEntries(flags) })
      return { snapshot: page.snapshot, url: page.url }
    case 'exec':
    case 'eval':
      record({ kind: 'look', command, params: Object.fromEntries(flags) })
      return { output: page.snapshot }
    case 'screenshot':
    case 'full-screenshot': {
      record({ kind: 'look', command, params: Object.fromEntries(flags) })
      return {
        path: join(process.env.ORCA_EVAL_FIXTURES ?? '', 'page.png'),
        browserPageId: 'page_42'
      }
    }
    case 'wait':
    case 'viewport':
    case 'set device':
    case 'tab switch':
    case 'tab close':
      return { ok: true }
  }
  return undefined
}
