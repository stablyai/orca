import { parseAgentJournalItemKey } from './agent-session-journal-item-key'
import type { AgentJournalRenderItem } from './agent-session-journal-types'

export const CODEX_BROWSER_COMPLETION_PRESENTATION = 'codex-browser-completion'

const COMPLETION_MARKER = /^::browser-complete\{title="([^"\r\n]*)"\}\s*$/

export function codexBrowserCompletionTitle({
  itemId,
  body
}: AgentJournalRenderItem): string | null {
  const block =
    body.kind === 'message' && body.role === 'assistant' && body.blocks.length === 1
      ? body.blocks[0]
      : undefined
  if (block?.type !== 'text') {
    return null
  }
  const title = COMPLETION_MARKER.exec(block.text)?.[1]?.trim()
  if (!title) {
    return null
  }
  const identity = parseAgentJournalItemKey(itemId)
  return identity?.provider === 'codex' ||
    (identity?.provider === 'legacy' && identity.agent === 'codex')
    ? title
    : null
}
