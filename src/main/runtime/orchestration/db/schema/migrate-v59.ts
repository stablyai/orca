import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Record the agent role a worker-start assigned to its Task. */
export function migrateV59(db: Database.Database, current: number): void {
  if (current >= 59) {
    return
  }
  if (!hasColumn(db, 'tasks', 'kind')) {
    db.exec('ALTER TABLE tasks ADD COLUMN kind TEXT')
  }
}
