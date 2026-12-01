import { pathToFileURL } from 'node:url'
import Database from '../../../sqlite/sync-database'
import type { JournalDatabaseLogicalRevision } from './journal-domain-vacuum-manifest'

/** Meta stamp written inside the compacted copy once verified so compaction runs at most once. */
export const JOURNAL_COMPACTION_V1_DONE = 'journal.compaction.v1_done'

/** O(1) B-tree rightmost-leaf rowid summary used to detect commits between snapshot and swap. */
export function readJournalLogicalRevision(db: Database.Database): JournalDatabaseLogicalRevision {
  const max = (sql: string) => Number(db.prepare(sql).get()?.m ?? 0)
  return {
    maxItemRowId: max('SELECT MAX(rowid) AS m FROM journal_items'),
    maxRecordRowId: max('SELECT MAX(rowid) AS m FROM agent_session_records'),
    maxChatRowId: max('SELECT MAX(rowid) AS m FROM journal_chat_state'),
    maxEventRowId: max('SELECT MAX(rowid) AS m FROM journal_events'),
    maxMetaRowId: max('SELECT MAX(rowid) AS m FROM agent_session_store_meta')
  }
}

export function logicalRevisionsEqual(
  a: JournalDatabaseLogicalRevision,
  b: JournalDatabaseLogicalRevision
): boolean {
  return (
    a.maxItemRowId === b.maxItemRowId &&
    a.maxRecordRowId === b.maxRecordRowId &&
    a.maxChatRowId === b.maxChatRowId &&
    a.maxEventRowId === b.maxEventRowId &&
    a.maxMetaRowId === b.maxMetaRowId
  )
}

function openImmutableReadOnly(dbPath: string): Database.Database {
  const uri = `${pathToFileURL(dbPath).href}?mode=ro&immutable=1`
  return new Database(uri, { readonly: true })
}

/** Reads the logical revision without creating `-wal`/`-shm` sidecars or mutating file mtimes. */
export function readJournalLogicalRevisionImmutable(
  dbPath: string
): JournalDatabaseLogicalRevision | null {
  try {
    const db = openImmutableReadOnly(dbPath)
    try {
      return readJournalLogicalRevision(db)
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

/** Defense-in-depth check before deleting a leftover Windows `.bak` on startup (zero sidecars). */
export function hasCompactedDatabaseMarker(dbPath: string): boolean {
  try {
    const db = openImmutableReadOnly(dbPath)
    try {
      const row = db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_COMPACTION_V1_DONE)
      return typeof row?.value === 'string' && row.value.length > 0
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}
