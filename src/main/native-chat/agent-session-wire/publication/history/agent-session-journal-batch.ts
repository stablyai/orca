import { journalItemsById } from './agent-session-journal-item-index'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '#shared/agent-session/journal/agent-session-journal-position'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalBatch } from '#shared/agent-session/agent-session-wire'
import type { JournalOutcomeReadRow } from '../../../agent-session-journal/replay/journal-read-row'

/** What the rows changed, as it reads now: a touched item that is no longer there was removed. */
export function projectJournalBatch(
  rows: readonly JournalOutcomeReadRow[],
  readSnapshot: (touched: Set<string>) => AgentJournalSnapshot
): Omit<AgentSessionJournalBatch, 'cursor'> {
  const touched = new Set<string>()
  for (const row of rows) {
    for (const itemId of row.itemIds) {
      touched.add(itemId)
    }
    for (const clientMessageId of row.submissionIds) {
      touched.add(agentJournalSubmissionKey(clientMessageId))
    }
  }
  const snapshot = readSnapshot(touched)
  const live = journalItemsById(snapshot.items)
  const touchedIds = [...touched]
  return {
    items: touchedIds
      .map((itemId) => live.get(itemId))
      .filter((item) => item !== undefined)
      .sort(compareAgentJournalItems),
    removedItemIds: touchedIds.filter((itemId) => !live.has(itemId)),
    submissions: snapshot.submissions.filter((submission) =>
      touched.has(agentJournalSubmissionKey(submission.clientMessageId))
    )
  }
}
