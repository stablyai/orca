import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Who started a Dispatch, and a coordinator Run, stamped once when it is made. Skipped when present. */
export function migrateV55(db: Database.Database, current: number): void {
  if (current >= 55) {
    return
  }
  for (const table of ['dispatch_contexts', 'coordinator_runs']) {
    if (!hasColumn(db, table, 'starter_person')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN starter_person TEXT`)
    }
  }
}
