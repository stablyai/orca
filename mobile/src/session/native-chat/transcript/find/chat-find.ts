import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { escapeRegex } from '#shared/text/regex-escaping'

type MessageHit = {
  row: NativeChatMessage
  before: string
  match: string
  after: string
}

// One result per message. Match the list model, including rows outside the drawn window.
export function findChatMessages(rows: readonly NativeChatMessage[], query: string): MessageHit[] {
  const needle = query.trim()
  if (!needle) {
    return []
  }
  const pattern = new RegExp(escapeRegex(needle), 'iu')
  const hits: MessageHit[] = []
  for (const row of rows) {
    if (row.role !== 'user' && row.role !== 'assistant') {
      continue
    }
    for (const block of row.blocks) {
      if (block.type !== 'text') {
        continue
      }
      const result = pattern.exec(block.text)
      if (result) {
        const end = result.index + result[0].length
        hits.push({
          row,
          before: block.text.slice(Math.max(0, result.index - 12), result.index).trimStart(),
          match: result[0],
          after: block.text.slice(end, end + 60)
        })
        break
      }
    }
  }
  return hits
}
