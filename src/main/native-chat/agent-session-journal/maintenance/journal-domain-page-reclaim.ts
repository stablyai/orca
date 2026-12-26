import type Database from '../../../sqlite/sync-database'
import type { JournalDomainMaintenanceResult } from './journal-domain-maintenance'
import { forgottenJournalChatBounds } from './journal-forgotten-chats'

// Worker-only: the journal SQL writer runs this, and an event-loop import would bring it under the main-blocking ratchet.

// Free pages up to min(5%, 64 MiB) stay for SQLite to reuse; returning one moves a live page.
const RECLAIM_KEEP_FREE_SHARE = 0.05
const RECLAIM_KEEP_FREE_BYTES = 64 * 1024 * 1024
// 256 pages share one commit's header and pointer-map writes; 4 ms bounds a queued writer's wait.
const RECLAIM_PAGES_PER_STEP = 256
const RECLAIM_STEP_MS = 4
const RECLAIM_FILE_SQL = `SELECT c.page_count, f.freelist_count, s.page_size
  FROM pragma_page_count AS c, pragma_freelist_count AS f, pragma_page_size AS s`

/** One step in the admitted writer transaction, with no checkpoint or alternate admission path. */
export function reclaimJournalDomainPage(db: Database.Database): JournalDomainMaintenanceResult {
  const started = performance.now()
  const file = db.prepare(RECLAIM_FILE_SQL).get() ?? {}
  const keep = Math.min(
    Number(file.page_count) * RECLAIM_KEEP_FREE_SHARE,
    RECLAIM_KEEP_FREE_BYTES / Number(file.page_size)
  )
  let excess = Number(file.freelist_count) - Math.floor(keep)
  for (
    let pages = 0;
    excess > 0 &&
    pages < RECLAIM_PAGES_PER_STEP &&
    (pages === 0 || performance.now() - started < RECLAIM_STEP_MS);
    pages++
  ) {
    db.exec('PRAGMA incremental_vacuum(1)')
    excess--
  }
  return { kind: 'page-reclaim', more: excess > 0, sweepEmpty: excess <= 0 && sweepEmpty(db) }
}

function sweepEmpty(db: Database.Database): boolean {
  try {
    return (
      db.prepare('SELECT 1 FROM journal_retire_pending LIMIT 1').get() === undefined &&
      db
        .prepare('SELECT 1 FROM agent_session_store_meta WHERE key>? AND key<? LIMIT 1')
        .get(...forgottenJournalChatBounds(null)) === undefined
    )
  } catch {
    // Leave schema and read failures to the regular sweep.
    return false
  }
}
