import type { JournalSqlScope } from './journal-sql-scope'

/** A cancellation can retire the sidebar warning only after the same journal snapshot proves
 *  there is no queued card or unconfirmed delivery. Both probes stop on the first index entry. */
export function usageLimitQueueEmpty({ db, sessionId, epoch }: JournalSqlScope): boolean {
  const card = db
    .prepare(`SELECT 1 FROM journal_queue_cards INDEXED BY journal_queue_order
      WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') LIMIT 1`)
    .get(sessionId, epoch)
  if (card) {
    return false
  }
  const delivery = db
    .prepare(`SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_recovery
      WHERE session_id=? AND epoch=? AND current=1
      AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0)) LIMIT 1`)
    .get(sessionId, epoch)
  return !delivery
}
