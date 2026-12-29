import type { AgentJournalRenderItem, AgentJournalSubmission } from './agent-session-journal-types'
import { agentJournalSubmissionKey } from './agent-session-journal-item-key'

/** The messages a turn answered, by the provider's own record: its opener, then each send the
 *  provider accepted into the turn as a steer (`answeredInTurn`). A message's turn scope alone is
 *  not evidence: the host assigns it at handover, before the provider takes the input.
 *  `turnItemId`: the turn row's journal item key. */
export function journalTurnAnsweredMessages(
  journal: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  },
  opener: AgentJournalRenderItem | null | undefined,
  turnItemId: string
): AgentJournalRenderItem[] {
  const messages = opener ? [opener] : []
  const taken = new Set(messages)
  // The first item under each key, indexed once and only for a turn that took a steer.
  let byKey: Map<string, AgentJournalRenderItem> | undefined
  const itemOf = (key: string) => {
    if (!byKey) {
      byKey = new Map()
      for (const item of journal.items) {
        if (!byKey.has(item.itemId)) {
          byKey.set(item.itemId, item)
        }
      }
    }
    return byKey.get(key)
  }
  for (const submission of journal.submissions) {
    if (
      submission.answeredInTurn?.via === 'steer' &&
      submission.answeredInTurn.turnItemId === turnItemId
    ) {
      const item = itemOf(agentJournalSubmissionKey(submission.clientMessageId))
      if (item && !taken.has(item)) {
        taken.add(item)
        messages.push(item)
      }
    }
  }
  return messages
}
