import { parseAgentJournalItemKey } from './agent-session-journal-item-key'
import type { AgentJournalRenderItem } from './agent-session-journal-types'

const CODEX_BROWSER_COMPLETION = /^::browser-complete\{[^}\r\n]*\}\s*$/

export function isCodexBrowserCompletionItem({ itemId, body }: AgentJournalRenderItem): boolean {
  if (body.kind !== 'message' || body.role !== 'assistant' || body.blocks.length !== 1) {
    return false
  }
  const block = body.blocks[0]
  if (block?.type !== 'text' || !CODEX_BROWSER_COMPLETION.test(block.text)) {
    return false
  }
  const identity = parseAgentJournalItemKey(itemId)
  return (
    identity?.provider === 'codex' ||
    (identity?.provider === 'legacy' && identity.agent === 'codex')
  )
}
