import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Whom a Dispatch acts for, stamped once when it is made. Skipped when present. */
export function migrateV54(db: Database.Database, current: number): void {
  if (current >= 54) {
    return
  }
  if (!hasColumn(db, 'dispatch_contexts', 'acts_for')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN acts_for TEXT')
  }
}
