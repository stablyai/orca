import type Database from '../sqlite/sync-database'

export function shrinkFeishuInboxMemory(db: Database.Database): void {
  if (!db.isTransaction) {
    try {
      db.pragma('shrink_memory')
    } catch {
      // Best-effort release of idle SQLite page cache.
    }
  }
}
