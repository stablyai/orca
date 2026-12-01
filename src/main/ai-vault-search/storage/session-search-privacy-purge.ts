import type SyncDatabase from '../../sqlite/sync-database'
import { PARTIAL_FILE_CURSOR } from './session-search-file-cursor'
import { deleteSearchMessages } from './session-search-message-rows'
import { recordSessionSearchDeletedRows } from './session-search-index-compaction'
import {
  sessionSearchPrivacy,
  sessionSearchPrivacyLists,
  type SessionSearchPrivacy,
  type SessionSearchPrivacyLists
} from './session-search-privacy'

const EXCLUDED_KEY = 'privacy_excluded_session_ids'
const LISTED_KEY = 'privacy_never_index_sha256'
// Set with a purge and cleared only by a WAL truncation that completed, so a busy checkpoint or a
// stop before it is retried at the next open.
const CHECKPOINT_PENDING_KEY = 'privacy_wal_checkpoint_pending'

function metaValue(db: SyncDatabase, key: string): string | null {
  const value = db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value
  return typeof value === 'string' ? value : null
}

function storedList(db: SyncDatabase, key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(metaValue(db, key) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : []
  } catch {
    return []
  }
}

/** Delete the chosen sessions, and every orphan a replaced generation left for later cleanup. */
function deleteSessionRows(db: SyncDatabase, where: string, ...params: string[]): void {
  for (const row of db.prepare(`SELECT id FROM sessions ${where}`).all(...params)) {
    const id = Number(row.id)
    db.prepare('UPDATE files SET session_row_id = NULL WHERE session_row_id = ?').run(id)
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  }
  const orphaned = db
    .prepare(
      'SELECT DISTINCT session_row_id AS id FROM messages WHERE session_row_id NOT IN (SELECT id FROM sessions)'
    )
    .all()
  for (const row of orphaned) {
    recordSessionSearchDeletedRows(db, deleteSearchMessages(db, Number(row.id)))
  }
}

/**
 * Bring an opened index in line with the owner's lists before any reader opens. A newly excluded
 * session's rows are deleted; a newly listed hash deletes every row, since stored text cannot be
 * searched for a hash. Either way the bytes go too: deleted pages are zeroed, FTS segments are
 * merged so no posting survives, and the WAL is checkpointed. Lifting an exclusion or a hash, or
 * listing a new one, rereads every transcript under the current lists.
 */
export function applySessionSearchPrivacy(
  db: SyncDatabase,
  lists: SessionSearchPrivacyLists = { excludedSessionIds: [], neverIndexSha256: [] }
): SessionSearchPrivacy {
  const privacy = sessionSearchPrivacy(lists)
  const sorted = sessionSearchPrivacyLists(privacy)
  const before = { excluded: storedList(db, EXCLUDED_KEY), listed: storedList(db, LISTED_KEY) }
  const newlyExcluded = sorted.excludedSessionIds.filter((id) => !before.excluded.includes(id))
  const newlyListed = sorted.neverIndexSha256.some((hash) => !before.listed.includes(hash))
  const lifted =
    before.excluded.some((id) => !privacy.excludedSessionIds.has(id)) ||
    before.listed.some((hash) => !privacy.neverIndexSha256.has(hash))
  const purging = newlyListed || newlyExcluded.length > 0
  if (purging) {
    db.pragma('secure_delete = ON')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    if (newlyListed) {
      deleteSessionRows(db, '')
    } else if (newlyExcluded.length > 0) {
      deleteSessionRows(
        db,
        'WHERE session_id IN (SELECT value FROM json_each(?))',
        JSON.stringify(newlyExcluded)
      )
    }
    if (purging) {
      db.prepare("INSERT INTO messages_fts(messages_fts) VALUES ('optimize')").run()
    }
    if (newlyListed || lifted) {
      // A partial cursor forces a whole read, which replaces each session's rows.
      db.prepare('UPDATE files SET byte_offset = ?').run(PARTIAL_FILE_CURSOR)
    }
    const save = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)')
    save.run(EXCLUDED_KEY, JSON.stringify(sorted.excludedSessionIds))
    save.run(LISTED_KEY, JSON.stringify(sorted.neverIndexSha256))
    if (purging) {
      save.run(CHECKPOINT_PENDING_KEY, '1')
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  } finally {
    if (purging) {
      db.pragma('secure_delete = OFF')
    }
  }
  if (metaValue(db, CHECKPOINT_PENDING_KEY) !== null) {
    truncateWal(db)
  }
  return privacy
}

/** The WAL still holds frames from before the purge until a truncation completes. */
function truncateWal(db: SyncDatabase): void {
  const result = db.pragma('wal_checkpoint(TRUNCATE)')
  const row: unknown = Array.isArray(result) ? result[0] : undefined
  const busy = typeof row === 'object' && row !== null && 'busy' in row ? row.busy : 1
  if (busy === 0) {
    db.prepare('DELETE FROM meta WHERE key = ?').run(CHECKPOINT_PENDING_KEY)
    db.pragma('wal_checkpoint(TRUNCATE)')
  }
}
