import type Database from '../../../sqlite/sync-database'
import type { StoredAgentSessionBackground } from './agent-session-tab-table'

/** Legacy JSON list of open chats with no tab; left frozen on upgrade so older builds can downgrade. */
const BACKGROUND_SESSIONS = 'background_sessions'
/** Marks `agent_session_background` authoritative so an empty table never falls back to the frozen blob. */
const BACKGROUND_SESSIONS_IN_ROWS = 'background_sessions_rows'
/** TEMPORARY: marks the one-time background backfill done; delete with it after the next release. */
const BACKGROUND_SESSIONS_BACKFILLED = 'background_sessions_backfilled'

export type AgentSessionBackgroundDiff = { add: string[]; remove: string[] }

export function ensureAgentSessionBackgroundTable(db: Database.Database): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS agent_session_background (session_id TEXT PRIMARY KEY) WITHOUT ROWID'
  )
}

function readMeta(db: Database.Database, key: string): unknown {
  return db.prepare('SELECT value FROM agent_session_store_meta WHERE key = ?').get(key)?.value
}

/** Sets or, with null, removes one store meta key. */
function writeMeta(db: Database.Database, key: string, value: string | null): void {
  db.prepare(
    value === null
      ? 'DELETE FROM agent_session_store_meta WHERE key = ?1'
      : 'INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?1, ?2)'
  ).run(...(value === null ? [key] : [key, value]))
}

function hasBackgroundTable(db: Database.Database): boolean {
  return (
    db
      .prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'agent_session_background'"
      )
      .get() !== undefined
  )
}

function usesBackgroundRows(db: Database.Database): boolean {
  return readMeta(db, BACKGROUND_SESSIONS_IN_ROWS) !== undefined && hasBackgroundTable(db)
}

function readLegacyBackgroundSessionIds(db: Database.Database): string[] {
  const value = readMeta(db, BACKGROUND_SESSIONS)
  try {
    const ids: unknown = typeof value === 'string' ? JSON.parse(value) : []
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    // An unreadable list only costs those chats their open state: their mail waits.
    return []
  }
}

export function hasAgentSessionBackgroundId(db: Database.Database, sessionId: string): boolean {
  if (usesBackgroundRows(db)) {
    return (
      db
        .prepare('SELECT 1 AS present FROM agent_session_background WHERE session_id = ?')
        .get(sessionId) !== undefined
    )
  }
  return readLegacyBackgroundSessionIds(db).includes(sessionId)
}

export function readAgentSessionBackgroundMeta(
  db: Database.Database
): StoredAgentSessionBackground {
  const ids = usesBackgroundRows(db)
    ? db
        .prepare('SELECT session_id FROM agent_session_background')
        .all()
        .map((row) => String(row.session_id))
    : readLegacyBackgroundSessionIds(db)
  return {
    ids,
    backfilled: readMeta(db, BACKGROUND_SESSIONS_BACKFILLED) !== undefined
  }
}

/** Most tab writes keep the background list (`background: null`); those writes skip it. */
export function writeAgentSessionBackgroundMeta(
  db: Database.Database,
  write: { background: AgentSessionBackgroundDiff | null; backgroundBackfilled: boolean }
): void {
  if (write.background) {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO agent_session_background (session_id) VALUES (?)'
    )
    if (readMeta(db, BACKGROUND_SESSIONS_IN_ROWS) === undefined) {
      // First write copies the legacy blob into rows once; the blob stays frozen for downgrade safety.
      for (const id of readLegacyBackgroundSessionIds(db)) {
        insert.run(id)
      }
      writeMeta(db, BACKGROUND_SESSIONS_IN_ROWS, '1')
    }
    for (const id of write.background.add) {
      insert.run(id)
    }
    if (write.background.remove.length > 0) {
      const remove = db.prepare('DELETE FROM agent_session_background WHERE session_id = ?')
      for (const id of write.background.remove) {
        remove.run(id)
      }
    }
  }
  if (write.backgroundBackfilled) {
    writeMeta(db, BACKGROUND_SESSIONS_BACKFILLED, '1')
  }
}
