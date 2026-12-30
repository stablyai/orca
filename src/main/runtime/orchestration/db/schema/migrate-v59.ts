import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** The coordinator address whose forwarded mail holds a paired worker's pending ask. */
export function migrateV59(db: Database.Database, current: number): void {
  if (current >= 59) {
    return
  }
  if (!hasColumn(db, 'remote_owned_questions', 'held_by')) {
    db.exec('ALTER TABLE remote_owned_questions ADD COLUMN held_by TEXT')
  }
}
