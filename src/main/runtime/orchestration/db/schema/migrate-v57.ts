import type { OrchestrationDb } from '../orchestration-db'

/** Who claimed a pending decision gate. Skipped when the column is already present. */
export function migrateV57(this: OrchestrationDb, current: number): void {
  if (current >= 57) {
    return
  }
  if (!this.hasColumn('decision_gates', 'resolved_by')) {
    this.db.exec('ALTER TABLE decision_gates ADD COLUMN resolved_by TEXT')
  }
}
