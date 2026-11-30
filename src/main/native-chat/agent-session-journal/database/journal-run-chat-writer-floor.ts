import { statSync } from 'node:fs'
import Database from '../../../sqlite/sync-database'
import { journalDomainDatabasePath } from './journal-database-paths'

const WRITER_FLOOR_KEY = 'journal.run-chat-retirement-writer-version'

/** Undefined means absent. Null means the floor could not be established. */
export function readJournalRunChatWriterFloor(stateDirectory: string): number | undefined | null {
  const path = journalDomainDatabasePath(stateDirectory)
  try {
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat) {
      return undefined
    }
    if (!stat.isFile()) {
      return null
    }
    const db = new Database(path, { readonly: true, fileMustExist: true })
    try {
      const table = db
        .prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?")
        .get('agent_session_store_meta')
      if (!table) {
        return undefined
      }
      const row = db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key = ?')
        .get(WRITER_FLOOR_KEY)
      if (!row) {
        return undefined
      }
      const { value } = row
      if (typeof value !== 'string' || value.length > 16) {
        return null
      }
      const floor = Number(value)
      return Number.isSafeInteger(floor) && floor >= 0 && String(floor) === value ? floor : null
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}
