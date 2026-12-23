// What the voice model hears about this chat before it speaks: the latest requests, final answers
// and earlier voice exchanges of this one thread, read from Codex's canonical timeline. No tool
// output, reasoning, commentary, other threads or workspace listing is included.

import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { codexRealtimeDelegationInput } from '../items/codex-realtime-delegation-text'

export type CodexVoiceInitialItem = { role: 'user' | 'assistant'; text: string }

export type CodexVoiceConnection = Pick<CodexAppServerConnection, 'closed' | 'request'>

const TIMELINE_PAGE = 80
// Codex accepts 128 items and about 8,192 tokens; stay far below both.
const MAX_ITEMS = 24
const MAX_ITEM_CHARS = 1_200
const MAX_TOTAL_CHARS = 8_000
const HISTORY_TIMEOUT_MS = 5_000

/** Best effort: without readable history the voice starts empty; the chat's agent keeps it all. */
export async function readCodexVoiceInitialItems(
  connection: CodexVoiceConnection,
  threadId: string
): Promise<CodexVoiceInitialItem[]> {
  try {
    const page = await connection.request(
      'thread/timeline/list',
      { threadId, limit: TIMELINE_PAGE },
      { timeoutMs: HISTORY_TIMEOUT_MS }
    )
    const { data } = readRecord(page)
    return Array.isArray(data) ? codexVoiceInitialItemsFromTimeline(data) : []
  } catch {
    return []
  }
}

/** Timeline entries arrive oldest first; the newest exchanges win the budget. */
export function codexVoiceInitialItemsFromTimeline(
  entries: readonly unknown[]
): CodexVoiceInitialItem[] {
  const ordered: CodexVoiceInitialItem[] = []
  // A legacy model may leave its answer unphased; the turn's last message is then the answer,
  // unless the turn also gave a final answer.
  const unphasedAnswer = new Map<string, string>()
  const answeredTurns = new Set<string>()
  const spokenByUser = new Set<string>()
  for (const raw of entries) {
    const entry = readRecord(raw)
    const turnId = readString(entry, 'turnId') ?? ''
    const item = readRecord(entry.item)
    if (entry.type === 'realtime' && item.type === 'transcriptSegment') {
      const role = readString(item, 'role')
      const text = readString(item, 'text')
      if ((role === 'user' || role === 'assistant') && text) {
        ordered.push({ role, text })
        if (role === 'user') {
          spokenByUser.add(normalized(text))
        }
      }
    } else if (entry.type === 'item' && item.type === 'userMessage') {
      const raw = userText(item)
      const handedOff = raw === null ? null : codexRealtimeDelegationInput(raw)
      const text = handedOff ?? raw
      // A hand-off repeats speech only when that transcript came just before it.
      if (text && !(handedOff !== null && spokenByUser.has(normalized(handedOff)))) {
        ordered.push({ role: 'user', text })
      }
      spokenByUser.clear()
    } else if (entry.type === 'item' && item.type === 'agentMessage') {
      const text = readString(item, 'text')
      if (text && item.phase === 'final_answer') {
        ordered.push({ role: 'assistant', text })
        answeredTurns.add(turnId)
        unphasedAnswer.delete(turnId)
      } else if (
        text &&
        (item.phase === null || item.phase === undefined) &&
        !answeredTurns.has(turnId)
      ) {
        unphasedAnswer.set(turnId, text)
      }
    } else if (entry.type === 'turnCompleted') {
      const text = unphasedAnswer.get(turnId)
      unphasedAnswer.delete(turnId)
      answeredTurns.delete(turnId)
      spokenByUser.clear()
      if (text) {
        ordered.push({ role: 'assistant', text })
      }
    }
  }
  const kept: CodexVoiceInitialItem[] = []
  let total = 0
  for (const item of ordered.toReversed()) {
    const text =
      item.text.length > MAX_ITEM_CHARS ? `${item.text.slice(0, MAX_ITEM_CHARS)}…` : item.text
    if (kept.length === MAX_ITEMS || total + text.length > MAX_TOTAL_CHARS) {
      break
    }
    total += text.length
    kept.push({ role: item.role, text })
  }
  return kept.toReversed()
}

function userText(item: Record<string, unknown>): string | null {
  const content = Array.isArray(item.content) ? item.content : []
  const parts = content.flatMap((part: unknown) => {
    const text = readString(readRecord(part), 'text')
    return text ? [text] : []
  })
  return parts.length > 0 ? parts.join('\n') : null
}

function normalized(text: string): string {
  return text.trim().replaceAll(/\s+/g, ' ').toLowerCase()
}
