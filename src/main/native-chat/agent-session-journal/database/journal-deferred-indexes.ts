import type Database from '../../../sqlite/sync-database'
import { QUEUE_CARD_SENDER_KIND_SQL } from './journal-submission-window-indexes'

// Built after startup when the writer is between drains: a sync build over a large profile's
// queue cards would hold the first open (#53792). Until it exists, queries keep their old plan.
const JOURNAL_DEFERRED_INDEXES = `
CREATE INDEX IF NOT EXISTS journal_queue_agent_cards
  ON journal_queue_cards(session_id, epoch, position, message_id)
  WHERE state IN ('waiting','returned') AND ${QUEUE_CARD_SENDER_KIND_SQL}='agent';`

const FIRST_TRY_MS = 30_000
const MAX_WAIT_MS = 5 * 60_000

/** Builds the indexes left out of open; false when the build failed. */
export function buildJournalDeferredIndexes(db: Database.Database): boolean {
  try {
    db.exec(JOURNAL_DEFERRED_INDEXES)
    return true
  } catch {
    return false
  }
}

/** One try, once startup has passed and the writer is idle; a failure keeps the old plan until next launch. */
export function startJournalDeferredIndexes(
  db: Database.Database,
  busy: () => boolean,
  delayMs = FIRST_TRY_MS
): void {
  const timer = setTimeout(() => {
    if (busy() || db.isTransaction) {
      startJournalDeferredIndexes(db, busy, Math.min(delayMs * 2, MAX_WAIT_MS))
    } else {
      buildJournalDeferredIndexes(db)
    }
  }, delayMs)
  timer.unref?.()
}
