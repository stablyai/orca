import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Whether a Dispatch was started in a turn its creator chat's connector conversation woke. */
export function migrateV47(db: Database.Database, current: number): void {
  if (current >= 47) {
    return
  }
  if (!hasColumn(db, 'dispatch_contexts', 'creator_turn_source')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN creator_turn_source TEXT')
  }
}
