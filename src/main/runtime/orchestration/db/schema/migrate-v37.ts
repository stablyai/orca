import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Record creators to distinguish self-bookkeeping from depth-1 workers; legacy nulls conservatively remain parents. */
export function migrateV37(db: Database.Database, current: number): void {
  if (current >= 37) {
    return
  }
  for (const column of ['creator_handle', 'creator_pane_key']) {
    if (!hasColumn(db, 'dispatch_contexts', column)) {
      db.exec(`ALTER TABLE dispatch_contexts ADD COLUMN ${column} TEXT`)
    }
  }
}
