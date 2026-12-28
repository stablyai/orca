import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Record the durable execution-host worktree instanceId on worker terminal custody rows. */
export function migrateV59(db: Database.Database, current: number): void {
  if (current >= 59) {
    return
  }
  if (!hasColumn(db, 'worker_terminal_resources', 'worktree_instance_id')) {
    db.exec('ALTER TABLE worker_terminal_resources ADD COLUMN worktree_instance_id TEXT')
  }
}
