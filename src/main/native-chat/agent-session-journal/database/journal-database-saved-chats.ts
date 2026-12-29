// Apart from journal-database.ts so the SQLite reader worker doesn't bundle the schema's Zod.

import Database from '../../../sqlite/sync-database'
import { readForgottenJournalChats } from '../maintenance/journal-forgotten-chats'

export const JOURNAL_BUSY_TIMEOUT_MS = 5000

export function journalDatabaseHoldsAgentSessions(source: string | Database.Database): boolean {
  const db =
    typeof source === 'string'
      ? new Database(source, {
          readonly: true,
          fileMustExist: true,
          timeout: JOURNAL_BUSY_TIMEOUT_MS
        })
      : source
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => name)
    )
    return (
      ['agent_session_records', 'agent_session_tabs'].some(
        (table) =>
          tables.has(table) && db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined
      ) ||
      // Deleted chats whose rows are still being removed: opening the store finishes them.
      (tables.has('agent_session_store_meta') && readForgottenJournalChats(db, null).length > 0)
    )
  } finally {
    if (typeof source === 'string') {
      db.close()
    }
  }
}
