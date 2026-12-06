import type { OrchestrationDb } from '../orchestration-db'

export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  const exists = this.db.prepare(
    "SELECT 1 FROM pragma_table_info('fenced_dispatch_mail') WHERE name = ?"
  )
  if (!exists.get('offered_at')) {
    this.db.exec('ALTER TABLE fenced_dispatch_mail ADD COLUMN offered_at TEXT')
  }
  if (!exists.get('acknowledged_at')) {
    this.db.exec('ALTER TABLE fenced_dispatch_mail ADD COLUMN acknowledged_at TEXT')
  }
}
