import type { OrchestrationDb } from '../orchestration-db'

export function migrateV57(this: OrchestrationDb, current: number): void {
  if (current >= 57) {
    return
  }
  for (const table of ['remote_placements', 'remote_dispatches']) {
    if (!this.hasColumn(table, 'knowledge_audience')) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN knowledge_audience TEXT`)
    }
  }
}
