import type Database from '../../sqlite/sync-database'
import { JournalSqlScope } from './journal-sql-scope'
import { settleJournalLazyOutputs } from './journal-stored-output'

/** Readiness and every value used for the answer belong to the same WAL snapshot. */
export function readJournalSqlProjection<T>(
  db: Database.Database,
  sessionId: string,
  read: (scope: JournalSqlScope) => T,
  onMissing: () => T = () => {
    throw new Error('chat needs conversion before reading')
  }
): T {
  db.exec('BEGIN')
  try {
    const epoch = journalChatEpoch(db, sessionId)
    const result = epoch === null ? onMissing() : read(new JournalSqlScope(db, sessionId, epoch))
    // What leaves the read is restored from this snapshot; reads that kept no item restore nothing.
    settleJournalLazyOutputs(result)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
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
