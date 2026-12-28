import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Give both local and federated worker attachments consumer generations so stale workers cannot acknowledge replacement mail. */
export function migrateV36(db: Database.Database, current: number): void {
  if (current >= 36) {
    return
  }
  for (const table of ['dispatch_contexts', 'remote_dispatch_attachments']) {
    if (!hasColumn(db, table, 'consumer_generation')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN consumer_generation INTEGER NOT NULL DEFAULT 0`)
    }
  }
}
