import type { OrchestrationDb } from '../orchestration-db'

export function migrateV58(this: OrchestrationDb, current: number): void {
  if (current >= 58) {
    return
  }
  if (!this.hasColumn('dispatch_contexts', 'knowledge_federated_origin')) {
    this.db.exec('ALTER TABLE dispatch_contexts ADD COLUMN knowledge_federated_origin TEXT')
  }
  if (!this.hasColumn('remote_dispatch_attachments', 'knowledge_audience')) {
    this.db.exec('ALTER TABLE remote_dispatch_attachments ADD COLUMN knowledge_audience TEXT')
  }
}
