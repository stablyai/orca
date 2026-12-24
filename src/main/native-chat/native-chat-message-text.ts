import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'

// Snapshots are cumulative. Hide an incomplete SGR suffix until the next snapshot resolves it.
// oxlint-disable-next-line no-control-regex
const SGR = /(?:\x1b\[|\x9b)[\d;:]*(?:m|$)|\x1b$/g

export function cleanNativeChatBody(body: AgentJournalItemBody): AgentJournalItemBody {
  if (body.kind !== 'message' || (body.role !== 'assistant' && body.role !== 'reasoning')) {
    return body
  }
  let blocks: AgentJournalMessageItem['blocks'] | undefined
  for (const [index, block] of body.blocks.entries()) {
    if (block.type !== 'text' || (!block.text.includes('\x1b') && !block.text.includes('\x9b'))) {
      continue
    }
    const text = block.text.replace(SGR, '')
    if (text !== block.text) {
      blocks ??= body.blocks.slice()
      blocks[index] = { ...block, text }
    }
  }
  return blocks ? { ...body, blocks } : body
}
