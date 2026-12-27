import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Passive live progress note recorded on an active worker Dispatch without mailing its coordinator. */
export function migrateV52(db: Database.Database, current: number): void {
  if (current >= 52) {
    return
  }
  for (const column of ['progress_note', 'progress_updated_at'] as const) {
    if (!hasColumn(db, 'dispatch_contexts', column)) {
      db.exec(`ALTER TABLE dispatch_contexts ADD COLUMN ${column} TEXT`)
    }
  }
}
