import { readRecord, readString } from '../codex-item-field-readers'
import { readCodexThreadItem } from '../../structured/items/codex-thread-item-identity'

const LIVE_TOOL_ITEM_TYPES: ReadonlySet<string> = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'webSearch',
  'imageView',
  'imageGeneration',
  'collabAgentToolCall',
  'subAgentActivity',
  'sleep',
  'contextCompaction'
])

export type CodexSharedLiveItemEffect =
  | { kind: 'tool-started'; key: string; survivesTurn: boolean }
  | { kind: 'tool-completed'; key: string }
  | null

/** Codex names each hook run; concurrent hooks must not share one hold. */
function readHookKey(params: unknown): string {
  const record = readRecord(params)
  const run = readRecord(record.run)
  const hook = readRecord(record.hook)
  const id =
    readString(run, 'id') ??
    readString(record, 'hookId') ??
    readString(record, 'id') ??
    readString(hook, 'id') ??
    'active'
  return `hook:${id}`
}

/** Classifies tool and hook lifecycle notifications that protect a sibling thread from close. */
export function classifyCodexSharedLiveItemNotification(
  method: string,
  params: unknown
): CodexSharedLiveItemEffect {
  if (method === 'item/started' || method === 'item/completed') {
    const item = readCodexThreadItem(readRecord(params).item)
    if (!item) {
      return null
    }
    const key = `item:${item.id}`
    if (method === 'item/started') {
      if (!LIVE_TOOL_ITEM_TYPES.has(item.type)) {
        return null
      }
      const survivesTurn =
        item.type === 'commandExecution' && item.source !== 'unifiedExecInteraction'
      return { kind: 'tool-started', key, survivesTurn }
    }
    return { kind: 'tool-completed', key }
  }
  if (method === 'hook/started') {
    return { kind: 'tool-started', key: readHookKey(params), survivesTurn: false }
  }
  if (method === 'hook/completed') {
    return { kind: 'tool-completed', key: readHookKey(params) }
  }
  return null
}
