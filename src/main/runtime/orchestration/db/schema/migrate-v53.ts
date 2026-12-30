import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Server-side brief fetch proof and optional dispatch-scoped brief context for `orchestration brief`. */
export function migrateV53(db: Database.Database, current: number): void {
  if (current >= 53) {
    return
  }
  for (const column of ['brief_fetched_at', 'brief_context'] as const) {
    if (!hasColumn(db, 'dispatch_contexts', column)) {
      db.exec(`ALTER TABLE dispatch_contexts ADD COLUMN ${column} TEXT`)
    }
  }
}
