import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** The boot a worker terminal's process started in, so a later boot proves it exited. Skipped when present. */
export function migrateV56(db: Database.Database, current: number): void {
  if (current >= 56) {
    return
  }
  if (!hasColumn(db, 'worker_terminal_resources', 'process_boot_id')) {
    db.exec('ALTER TABLE worker_terminal_resources ADD COLUMN process_boot_id TEXT')
  }
}
