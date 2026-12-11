import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { traceSessionSearch } from '../session-search-trace'
import { cjkShadowText, hasCjkShadow, withCjkShadow } from './session-search-cjk'
import { DIRECT_SESSION_SEARCH_COMMIT_CHARS } from './session-search-deferred-commit'
import { recordSessionSearchDeletedRows } from './session-search-index-compaction'
import {
  bumpIndexGeneration,
  readIndexGeneration,
  recordIndexMaintenance
} from './session-search-index-generation'

const DONE_KEY = 'cjk_shadow_backfill_done'
const CURSOR_KEY = 'cjk_shadow_backfill_rowid'
const PAGE_IDS = 256
// Persist progress through read-only stretches so a restart rescans at most this many pages.
const QUIET_PAGES_PER_MARK = 64

type ShadowUpdate = {
  id: number
  user: SqliteRow[string]
  assistant: SqliteRow[string]
  identifiers: SqliteRow[string]
  shadowed: string
}

function setMeta(db: SyncDatabase, key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(key, value)
}

/**
 * Rows indexed before CJK shadows existed get them in place from the stored prose, once, in
 * yielded pages bounded like a direct commit. Rows that already carry their shadow are skipped,
 * so a resumed or concurrent pass repeats no writes.
 */
export async function backfillSessionSearchCjkShadow(
  db: SyncDatabase,
  closed: () => boolean
): Promise<void> {
  if (db.prepare('SELECT 1 FROM meta WHERE key = ? AND value = ?').get(DONE_KEY, '1')) {
    return
  }
  const saved = Number(db.prepare('SELECT value FROM meta WHERE key = ?').get(CURSOR_KEY)?.value)
  let cursor = Number.isSafeInteger(saved) && saved > 0 ? saved : 0
  // A fresh index holds no rows written before this build.
  if (cursor === 0 && !db.prepare("SELECT 1 FROM messages WHERE role != 'tool' LIMIT 1").get()) {
    setMeta(db, DONE_KEY, '1')
    return
  }
  const first = db.prepare('SELECT id FROM messages WHERE id > ? ORDER BY id LIMIT 1')
  const page = db.prepare(
    `SELECT m.id, f.user_text, f.assistant_text, f.identifiers FROM messages m
     JOIN messages_fts f ON f.rowid = m.id
     WHERE m.id > ? AND m.id <= ? AND m.role != 'tool' ORDER BY m.id`
  )
  let quietPages = 0
  while (!closed()) {
    const start = first.get(cursor)
    if (!start) {
      setMeta(db, DONE_KEY, '1')
      db.prepare('DELETE FROM meta WHERE key = ?').run(CURSOR_KEY)
      return
    }
    let next = Number(start.id) + PAGE_IDS - 1
    const updates: ShadowUpdate[] = []
    let chars = 0
    for (const row of page.iterate(cursor, next)) {
      const prose =
        (typeof row.user_text === 'string' && row.user_text) ||
        (typeof row.assistant_text === 'string' ? row.assistant_text : '')
      const identifiers = typeof row.identifiers === 'string' ? row.identifiers : ''
      const shadow = cjkShadowText(prose)
      if (!shadow || hasCjkShadow(identifiers, shadow)) {
        continue
      }
      updates.push({
        id: Number(row.id),
        user: row.user_text,
        assistant: row.assistant_text,
        identifiers: row.identifiers,
        shadowed: withCjkShadow(identifiers, shadow)
      })
      // Admit first so a single oversized row still advances; resume after it next page.
      chars += prose.length
      if (chars >= DIRECT_SESSION_SEARCH_COMMIT_CHARS) {
        next = Number(row.id)
        break
      }
    }
    if (updates.length > 0) {
      if (closed()) {
        return
      }
      traceSessionSearch('cjkBackfill', () => writeShadows(db, updates, next))
      quietPages = 0
    } else if (++quietPages % QUIET_PAGES_PER_MARK === 0) {
      setMeta(db, CURSOR_KEY, String(next))
    }
    cursor = next
    await yieldToEventLoop()
  }
}

function writeShadows(db: SyncDatabase, updates: ShadowUpdate[], cursor: number): void {
  // A foreign writer may have replaced or reused a rowid since the read; leave such rows alone.
  const update = db.prepare(
    `UPDATE messages_fts SET identifiers = ?
     WHERE rowid = ? AND user_text IS ? AND assistant_text IS ? AND identifiers IS ?`
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    const before = readIndexGeneration(db)
    let updated = 0
    for (const row of updates) {
      updated += Number(
        update.run(row.shadowed, row.id, row.user, row.assistant, row.identifiers).changes
      )
    }
    // Each rewrite leaves the old postings for compaction, like a delete.
    recordSessionSearchDeletedRows(db, updated)
    if (updated > 0) {
      bumpIndexGeneration(db)
    }
    recordIndexMaintenance(db, before)
    setMeta(db, CURSOR_KEY, String(cursor))
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
