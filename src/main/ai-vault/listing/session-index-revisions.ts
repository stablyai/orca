import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'

function isStoredCount(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum
}

export function storedCount(value: unknown): number {
  if (!isStoredCount(value, Number.MAX_SAFE_INTEGER)) {
    throw new Error('Invalid session index count')
  }
  return value
}

export function readSessionIndexRevision(db: SyncDatabase): number | null {
  const raw = db.prepare("SELECT value FROM meta WHERE key='revision'").get()?.value
  // Older SQLite writers stored bound numbers as decimal TEXT, including "1.0".
  if (typeof raw !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) {
    return null
  }
  const value = Number(raw)
  return isStoredCount(value, Number.MAX_SAFE_INTEGER) ? value : null
}

export function clearSessionIndex(db: SyncDatabase): void {
  db.exec('DELETE FROM scans; DELETE FROM rows; DELETE FROM views; DELETE FROM view_issues')
}

/** A writer holds BEGIN IMMEDIATE here; the scan sequence survives a reset so retired tickets stay retired. */
export function writableSessionIndexRevision(db: SyncDatabase): number {
  const revision = readSessionIndexRevision(db)
  if (revision !== null && revision < Number.MAX_SAFE_INTEGER) {
    return revision
  }
  clearSessionIndex(db)
  db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('revision','0')").run()
  return 0
}

export function storedRevisions(db: SyncDatabase, view: SqliteRow, generation: number | null) {
  if (generation === null) {
    throw new Error('Invalid shared session index revision')
  }
  const latestTicket = storedCount(
    db.prepare("SELECT seq FROM sqlite_sequence WHERE name='scans'").get()?.seq ?? 0
  )
  const { revision: hostIndex, project_revision: projectIndex, scan_ticket: ticket } = view
  return isStoredCount(hostIndex, generation) &&
    isStoredCount(projectIndex, hostIndex) &&
    isStoredCount(ticket, latestTicket) &&
    ticket > 0
    ? { hostIndex, projectIndex, ticket }
    : null
}
