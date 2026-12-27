import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** The home's release deadline for hosts that cannot release settled workers themselves. */
export function migrateV45(db: Database.Database, current: number): void {
  if (current >= 45) {
    return
  }
  for (const column of ['home_auto_release_at', 'home_auto_release_state']) {
    if (!hasColumn(db, 'federated_dispatches', column)) {
      db.exec(`ALTER TABLE federated_dispatches ADD COLUMN ${column} TEXT`)
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_federated_dispatches_home_auto_release
      ON federated_dispatches(home_auto_release_at) WHERE home_auto_release_at IS NOT NULL;
  `)
}
