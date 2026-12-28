import { agentSessionCurrentContextRows } from '../agent-session/conversation-context/agent-session-context-clear'
import { MAX_CONTEXT_CHARS } from '../agent-session/requests/agent-session-context-budget'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionState } from '../agent-session/view/live-read/structured-agent-session-reducer'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { agentChatEntryOf } from './agent-chat-entries'
import type { DesktopChatMessage } from './desktop-chat-snapshot'

export function desktopChatMessages(
  state: Pick<StructuredAgentSessionState, 'items' | 'submissions'>,
  limit: number
): DesktopChatMessage[] {
  const { items } = agentSessionCurrentContextRows(state.items)
  const withheld = new Set(
    state.submissions
      .filter((s) => s.dispatchState !== 'accepted')
      .map((s) => agentJournalSubmissionKey(s.clientMessageId))
  )
  const entries: DesktopChatMessage[] = []
  let remaining = MAX_CONTEXT_CHARS
  for (let i = items.length - 1; i >= 0 && remaining > 0 && entries.length < limit; i--) {
    const item = items[i]
    const body = item.body
    if (
      body.kind !== 'message' ||
      (body.role !== 'user' && body.role !== 'assistant') ||
      body.command?.idle ||
      withheld.has(item.itemId)
    ) {
      continue
    }
    const entry = agentChatEntryOf(
      { ...item, body: { ...body, blocks: body.blocks.filter((block) => block.type === 'text') } },
      () => false
    )
    if (entry?.kind !== 'message') {
      continue
    }
    const text = sliceAtCodeUnitLimit(entry.text, Math.min(remaining, 8000))
    if (!text) {
      break
    }
    remaining -= text.length
    entries.push({
      role: body.role,
      text,
      observedAt: item.observedAt || null,
      ...(body.state === 'running' ? { incomplete: true } : {}),
      ...(item.shortened || text.length < entry.text.length ? { shortened: true } : {})
    })
  }
  return entries.toReversed()
}
