import type SyncDatabase from '../../sqlite/sync-database'

const GENERATION_KEY = 'index_generation'
const INCARNATION_KEY = 'index_incarnation'
const MAINTENANCE_KEY = 'index_maintenance_generation'

export const SESSION_SEARCH_GENERATION_TRIGGERS = [
  'search_generation_file_insert',
  'search_generation_file_update',
  'search_generation_file_delete',
  'search_generation_orphan_reclaim'
] as const

const BUMP = `INSERT INTO meta(key, value) VALUES ('${GENERATION_KEY}', '1')
    ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1;`

/** Bump atomically across connections, including orphan reclamation that changes typo vocabulary. */
export const SESSION_SEARCH_GENERATION_SQL = `
CREATE TRIGGER IF NOT EXISTS search_generation_file_insert AFTER INSERT ON files BEGIN
  ${BUMP}
END;
CREATE TRIGGER IF NOT EXISTS search_generation_file_update AFTER UPDATE ON files BEGIN
  ${BUMP}
END;
CREATE TRIGGER IF NOT EXISTS search_generation_file_delete AFTER DELETE ON files BEGIN
  ${BUMP}
END;
CREATE TRIGGER IF NOT EXISTS search_generation_orphan_reclaim AFTER DELETE ON messages
WHEN NOT EXISTS (SELECT 1 FROM sessions WHERE id = OLD.session_row_id) BEGIN
  ${BUMP}
END;
`

export function bumpIndexGeneration(db: SyncDatabase): void {
  db.exec(BUMP)
}

/** Read the committed generation on each check, including other processes' writes. */
export function readIndexGeneration(db: SyncDatabase): number {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(GENERATION_KEY) as
    | { value: string }
    | undefined
  const parsed = row ? Number(row.value) : Number.NaN
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

/** Invisible-row cleanup changes raw generation for legacy clients without invalidating frozen hits. */
export function readIndexContentRevision(
  db: SyncDatabase,
  generation = readIndexGeneration(db)
): number {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(MAINTENANCE_KEY)
  const maintenance = Number(row?.value ?? 0)
  return generation - (Number.isSafeInteger(maintenance) && maintenance >= 0 ? maintenance : 0)
}

export function recordIndexMaintenance(db: SyncDatabase, before: number): void {
  const delta = readIndexGeneration(db) - before
  db.prepare(`INSERT INTO meta(key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + excluded.value`).run(
    MAINTENANCE_KEY,
    String(delta)
  )
}

export function readIndexIncarnation(db: SyncDatabase): string {
  const row: unknown = db.prepare('SELECT value FROM meta WHERE key = ?').get(INCARNATION_KEY)
  if (!row || typeof row !== 'object' || !('value' in row) || typeof row.value !== 'string') {
    throw new Error('Session search index has no incarnation.')
  }
  return row.value
}
