import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { JournalDomainMaintenanceResult } from './journal-domain-maintenance'

// Worker-only: the journal SQL writer runs this, and an event-loop import would bring it under the main-blocking ratchet.

// Free pages up to min(5%, 64 MiB) stay for SQLite to reuse; returning one moves a live page.
const RECLAIM_KEEP_FREE_SHARE = 0.05
const RECLAIM_KEEP_FREE_BYTES = 64 * 1024 * 1024
const RECLAIM_FILE_SQL = `SELECT c.page_count, f.freelist_count, s.page_size
  FROM pragma_page_count AS c, pragma_freelist_count AS f, pragma_page_size AS s`

function reclaimKeepFree(file: SqliteRow): number {
  return Math.floor(
    Math.min(
      Number(file.page_count) * RECLAIM_KEEP_FREE_SHARE,
      RECLAIM_KEEP_FREE_BYTES / Number(file.page_size)
    )
  )
}

/** One step in the admitted writer transaction, with no checkpoint or alternate admission path. */
export function reclaimJournalDomainPage(db: Database.Database): JournalDomainMaintenanceResult {
  const before = db.prepare(RECLAIM_FILE_SQL).get()
  if (!before || Number(before.freelist_count) <= reclaimKeepFree(before)) {
    return { kind: 'page-reclaim', more: false }
  }
  // One page per commit. PR #66093 ran up to 256 incremental_vacuum(1) calls in this
  // savepoint, so one WAL snapshot held every moved page. A checkpoint skips frames
  // past that snapshot's page count. That batch preceded a live journal_events page
  // of 4096 zero bytes (#71313). `more` is read back: a pointer-map step can change
  // the freelist by a different amount than one.
  db.exec('PRAGMA incremental_vacuum(1)')
  const after = db.prepare(RECLAIM_FILE_SQL).get()
  return {
    kind: 'page-reclaim',
    more: after !== undefined && Number(after.freelist_count) > reclaimKeepFree(after)
  }
}
