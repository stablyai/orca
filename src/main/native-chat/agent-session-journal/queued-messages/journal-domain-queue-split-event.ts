import type Database from '../../../sqlite/sync-database'
import { appendJournalSqlEvent } from '../maintenance/journal-sql-event-tail'
import { writeJournalDomainQueueReopenMark } from './journal-domain-queue-reopen-mark'

/** Publishes a split Send-all's changed cards and, given a hold, holds its later parts. */
export function appendJournalDomainQueueSplitEvent(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  hold: { since?: number } | null,
  changedIds: string[],
  savedAt: number,
  fence: number
): void {
  if (changedIds.length === 0 && !hold) {
    return
  }
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(target.sessionId, target.epoch)
  if (!head) {
    throw new Error('queue batch targets a retired chat epoch')
  }
  const splitSeq = Number(head.last_sequence) + 1
  if (hold) {
    writeJournalDomainQueueReopenMark(db, target, splitSeq, hold.since ?? splitSeq, 'split')
  }
  const change = { items: [], submissions: [], cards: changedIds }
  appendJournalSqlEvent(db, target, splitSeq, savedAt, change, { fence, observedAt: savedAt })
}
