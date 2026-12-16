import type { OrchestrationDb } from '../orchestration-db'

/** Record the connector delivery id that started a worker's creator turn on its Dispatch. */
export function migrateV58(this: OrchestrationDb, current: number): void {
  if (current >= 58) {
    return
  }
  if (!this.hasColumn('dispatch_contexts', 'creator_answer_delivery_id')) {
    this.db.exec('ALTER TABLE dispatch_contexts ADD COLUMN creator_answer_delivery_id TEXT')
  }
}
