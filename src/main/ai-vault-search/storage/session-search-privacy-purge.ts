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

/**
 * Bring an opened index in line with the owner's lists before any read or write: drop the rows of
 * excluded sessions now, and reread every transcript when an exclusion is lifted or the listed
 * hashes change, so no stored text predates the current lists.
 */
export function applySessionSearchPrivacy(
  db: SyncDatabase,
  lists: SessionSearchPrivacyLists = { excludedSessionIds: [], neverIndexSha256: [] }
): SessionSearchPrivacy {
  const privacy = sessionSearchPrivacy(lists)
  const sorted = sessionSearchPrivacyLists(privacy)
  const excluded = JSON.stringify(sorted.excludedSessionIds)
  const listed = JSON.stringify(sorted.neverIndexSha256)
  const previousExcluded = storedList(db, EXCLUDED_KEY)
  const listedChanged = (metaValue(db, LISTED_KEY) ?? '[]') !== listed
  const lifted = previousExcluded.some((id) => !privacy.excludedSessionIds.has(id))
  db.exec('BEGIN IMMEDIATE')
  try {
    if (sorted.excludedSessionIds.length > 0) {
      const sessions = db
        .prepare('SELECT id FROM sessions WHERE session_id IN (SELECT value FROM json_each(?))')
        .all(excluded)
      for (const row of sessions) {
        const id = Number(row.id)
        recordSessionSearchDeletedRows(db, deleteSearchMessages(db, id))
        db.prepare('UPDATE files SET session_row_id = NULL WHERE session_row_id = ?').run(id)
        db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
      }
    }
    if (lifted || listedChanged) {
      // A partial cursor forces a whole read, which replaces each session's rows.
      db.prepare('UPDATE files SET byte_offset = ?').run(PARTIAL_FILE_CURSOR)
    }
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(EXCLUDED_KEY, excluded)
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(LISTED_KEY, listed)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return privacy
}
