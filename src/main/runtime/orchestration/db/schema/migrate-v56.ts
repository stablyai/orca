import type { OrchestrationDb } from '../orchestration-db'

export function migrateV56(this: OrchestrationDb, current: number): void {
  if (current < 56 && !this.hasColumn('dispatch_contexts', 'knowledge_audience')) {
    this.db.exec('ALTER TABLE dispatch_contexts ADD COLUMN knowledge_audience TEXT')
  }
}
