import type { OrchestrationDb } from '../orchestration-db'

/** Who started a Dispatch, and a coordinator Run, stamped once when it is made. Skipped when present. */
export function migrateV55(this: OrchestrationDb, current: number): void {
  if (current >= 55) {
    return
  }
  for (const table of ['dispatch_contexts', 'coordinator_runs']) {
    if (!this.hasColumn(table, 'starter_person')) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN starter_person TEXT`)
    }
  }
}
