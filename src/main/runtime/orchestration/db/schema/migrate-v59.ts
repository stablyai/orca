import type { OrchestrationDb } from '../orchestration-db'

export function migrateV59(this: OrchestrationDb, current: number): void {
  if (current < 59 && !this.hasColumn('dispatch_contexts', 'knowledge_memory_flush')) {
    this.db.exec('ALTER TABLE dispatch_contexts ADD COLUMN knowledge_memory_flush TEXT')
  }
}
