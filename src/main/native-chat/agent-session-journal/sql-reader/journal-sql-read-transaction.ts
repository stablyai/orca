import type Database from '../../../sqlite/sync-database'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JOURNAL_CHAT_NEEDS_CONVERSION_MESSAGE } from '../journal-sql-failure'
import { settleJournalLazyOutputs } from '../output/journal-stored-output'

/** Readiness and every value used for the answer belong to the same WAL snapshot. */
export function readJournalSqlProjection<T>(
  db: Database.Database,
  sessionId: string,
  read: (scope: JournalSqlScope) => T
): T {
  db.exec('BEGIN')
  try {
    const epoch = journalChatEpoch(db, sessionId)
    if (epoch === null) {
      throw new Error(JOURNAL_CHAT_NEEDS_CONVERSION_MESSAGE)
    }
    const result = read(new JournalSqlScope(db, sessionId, epoch))
    // What leaves the read is restored from this snapshot; reads that kept no item restore nothing.
    settleJournalLazyOutputs(result)
    db.exec('COMMIT')
    return result
  } catch (error) {
    // SQLite may already have rolled back (IOERR, FULL); keep the read's own error.
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}

export function journalChatEpoch(db: Database.Database, sessionId: string): string | null {
  return (
    db
      .prepare('SELECT epoch FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL')
      .get(sessionId)
      ?.epoch?.toString() ?? null
  )
}
