import type SyncDatabase from '../../sqlite/sync-database'
import { ensureScopeCwdsTable } from './session-scope-cwds-table'
import {
  parsePersistedResumeSnapshot,
  type PersistedResumeSnapshot
} from './session-resume-snapshot-row'

// A side table keeps every parse row; its own version drops only resume points on a format change.
const RESUME_POINTS_VERSION = '1'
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
  const current = db.prepare("SELECT value FROM meta WHERE key = 'resume_points_version'").get()
  if (current?.value !== RESUME_POINTS_VERSION) {
    db.exec('DROP TABLE IF EXISTS resume_points')
  }
  db.exec(RESUME_POINTS_SQL)
  db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('resume_points_version', ?)").run(
    RESUME_POINTS_VERSION
  )
}

export function readResumePointRow(
  db: SyncDatabase,
  key: string
): PersistedResumeSnapshot | undefined {
  // A cache repair can drop the parse row before orphan cleanup runs.
  const row = db
    .prepare('SELECT snapshot FROM resume_points JOIN rows USING (path) WHERE path = ?')
    .get(key)
  if (typeof row?.snapshot !== 'string') {
    return undefined
  }
  try {
    return parsePersistedResumeSnapshot(JSON.parse(row.snapshot))
  } catch {
    return undefined
  }
}

export function writeResumePointRow(
  db: SyncDatabase,
  key: string,
  snapshot: PersistedResumeSnapshot
): void {
  db.prepare('INSERT OR REPLACE INTO resume_points(path, snapshot) VALUES (?, ?)').run(
    key,
    JSON.stringify(snapshot)
  )
}

export function deleteResumePointRow(db: SyncDatabase, key: string): void {
  db.prepare('DELETE FROM resume_points WHERE path = ?').run(key)
}

/** Resume points outlive nothing: drop those whose parse row was pruned or repaired away. */
export function deleteOrphanResumePoints(db: SyncDatabase): boolean {
  return (
    Number(
      db.prepare('DELETE FROM resume_points WHERE path NOT IN (SELECT path FROM rows)').run()
        .changes
    ) > 0
  )
}
