import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Record the connector delivery id that started a worker's creator turn on its Dispatch. */
export function migrateV58(db: Database.Database, current: number): void {
  if (current >= 58) {
    return
  }
  if (!hasColumn(db, 'dispatch_contexts', 'creator_answer_delivery_id')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN creator_answer_delivery_id TEXT')
  }
}
