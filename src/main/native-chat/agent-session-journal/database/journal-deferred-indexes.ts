import type Database from '../../../sqlite/sync-database'
import { QUEUE_CARD_SENDER_KIND_SQL } from './journal-submission-window-indexes'

// Built after open, when the writer is idle: a sync build over a large profile's queue cards
// would hold the first open (#53792). Until it exists, queries keep their plan without it.
const JOURNAL_DEFERRED_INDEXES = `
CREATE INDEX IF NOT EXISTS journal_queue_agent_cards
  ON journal_queue_cards(session_id, epoch, position, message_id)
  WHERE state IN ('waiting','returned') AND ${QUEUE_CARD_SENDER_KIND_SQL}='agent';`

/** Builds the indexes left out of open; false when the build failed and should be tried again. */
export function buildJournalDeferredIndexes(db: Database.Database): boolean {
  try {
    db.exec(JOURNAL_DEFERRED_INDEXES)
    return true
  } catch {
    return false
  }
}

// Per writer thread: each worker owns one database and builds its indexes once.
let pending = true

/** Builds once, at the first idle writable point the writer reports; a failure retries at the next. */
export function buildJournalDeferredIndexesWhenIdle(idleDb: Database.Database | undefined): void {
  if (pending && idleDb && !idleDb.isTransaction) {
    pending = !buildJournalDeferredIndexes(idleDb)
  }
}
