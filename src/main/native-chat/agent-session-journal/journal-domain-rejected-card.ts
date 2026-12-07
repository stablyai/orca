import type Database from '../../sqlite/sync-database'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionCommandTurnIdentity } from '../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { stopRejectedCard } from './connector-replies/journal-connector-stop-withdrawal'
import { pausedConsumedCard } from './journal-domain-kept-rejected-send'
import {
  journalDomainQueueRow,
  replaceJournalDomainQueueRow,
  type JournalDomainQueueRow
} from './journal-domain-queue-rows'
import {
  retireJournalDomainEditHolds,
  journalDomainEditLeaseDeadline
} from './journal-domain-edit-leases'
import type {
  JournalDomainSubmissionCommit,
  JournalDomainSubmissionTarget
} from './journal-domain-submission-records'

export function settleJournalDomainRejectedBatch(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  messageIds: readonly string[],
  send: AgentJournalSubmission,
  result: Pick<JournalDomainSubmissionCommit, 'cards'>
): void {
  const linked = messageIds.map((id) => journalDomainQueueRow(db, target, id))
  for (const row of linked) {
    if (!row || row.card.state !== 'dispatched' || row.card.consumedAs !== send.clientMessageId) {
      throw new Error('queued batch lost a dispatch source')
    }
    const card = {
      ...pausedConsumedCard(target.sessionId, row.card, send),
      // Returned cards require a fresh explicit Send and cannot start themselves.
      state: 'returned' as const,
      returnedReason: send.reason,
      returnedRejection: send.rejection ?? null,
      consumedAs: null
    }
    replaceJournalDomainQueueRow(db, target, row, card)
    result.cards.push(card)
  }
}

/** Settles the card a rejected send consumed (back to the queue, or out of it after a person's
 *  Stop) and releases its edit holds. */
export function settleJournalDomainRejectedCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  linkedCard: JournalDomainQueueRow,
  send: AgentJournalSubmission,
  savedAt: number,
  result: Pick<JournalDomainSubmissionCommit, 'cards' | 'editDeadline'>
): void {
  const reported =
    db
      .prepare(`SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`)
      .get(
        target.sessionId,
        target.epoch,
        agentJournalItemKey(structuredAgentSessionCommandTurnIdentity(send.clientMessageId))
      ) !== undefined
  const settled = pausedConsumedCard(
    target.sessionId,
    stopRejectedCard(db, target, linkedCard.card, send, reported),
    send
  )
  if (settled === linkedCard.card) {
    return
  }
  replaceJournalDomainQueueRow(db, target, linkedCard, settled)
  result.cards.push(settled)
  if (retireJournalDomainEditHolds(db, target, [settled.messageId])) {
    result.editDeadline = journalDomainEditLeaseDeadline(db, target, savedAt)
  }
}
