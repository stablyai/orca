import type SyncDatabase from '../../sqlite/sync-database'
import type { PersistedSessionParseCacheEntry } from './session-parse-cache-store'
import { ensureScopeCwdsTable } from './session-scope-cwds-table'
import {
  parsePersistedResumeSnapshot,
  type PersistedResumeSnapshot
} from './session-resume-snapshot-row'

// A side table, so adding it keeps every existing row instead of bumping the schema.
const RESUME_POINTS_SQL = `
CREATE TABLE IF NOT EXISTS resume_points(
  path TEXT PRIMARY KEY,
  -- JSON, validated on read like any other untrusted file content.
  snapshot TEXT NOT NULL
);
`

/** Tables beside `rows`, each created without touching existing rows. */
export function ensureSideTables(db: SyncDatabase): void {
  ensureScopeCwdsTable(db)
  db.exec(RESUME_POINTS_SQL)
}

export function withResumePoint(
  db: SyncDatabase,
  path: string,
  entry: PersistedSessionParseCacheEntry
): PersistedSessionParseCacheEntry {
  const resumeSnapshot = readResumePointRow(db, path)
  return resumeSnapshot ? { ...entry, resumeSnapshot } : entry
}

function readResumePointRow(db: SyncDatabase, path: string): PersistedResumeSnapshot | undefined {
  const row = db.prepare('SELECT snapshot FROM resume_points WHERE path = ?').get(path)
  if (typeof row?.snapshot !== 'string') {
    return undefined
  }
  try {
    return parsePersistedResumeSnapshot(JSON.parse(row.snapshot))
  } catch {
    return undefined
  }
}

/** Runs inside the caller's row transaction so a row and its resume point never disagree. */
export function resumePointWriter(
  db: SyncDatabase,
  keepExisting: boolean
): (path: string, snapshot: PersistedResumeSnapshot | undefined) => void {
  const insert = db.prepare(
    `INSERT OR ${keepExisting ? 'IGNORE' : 'REPLACE'} INTO resume_points(path, snapshot) VALUES (?, ?)`
  )
  const remove = db.prepare('DELETE FROM resume_points WHERE path = ?')
  return (path, snapshot) => {
    if (snapshot !== undefined) {
      insert.run(path, JSON.stringify(snapshot))
    } else if (!keepExisting) {
      remove.run(path)
    }
  }
}

export function deleteResumePointRow(db: SyncDatabase, path: string): void {
  db.prepare('DELETE FROM resume_points WHERE path = ?').run(path)
}

export function deleteOrphanResumePoints(db: SyncDatabase): boolean {
  return (
    Number(
      db.prepare('DELETE FROM resume_points WHERE path NOT IN (SELECT path FROM rows)').run()
        .changes
    ) > 0
  )
}
