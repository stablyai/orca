import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Whether a Dispatch's worker, and the workers under it, start as chats. Skipped when present. */
export function migrateV51(db: Database.Database, current: number): void {
  if (current >= 51) {
    return
  }
  if (!hasColumn(db, 'dispatch_contexts', 'chat_lineage')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN chat_lineage INTEGER')
  }
}
