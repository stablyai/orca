import type { OrchestrationDb } from '../orchestration-db'
import { SHARED_RUN_COORDINATORS_SQL } from '../runs/shared-run-coordinators'

export function migrateV54(this: OrchestrationDb, current: number): void {
  if (current >= 54) {
    return
  }
  if (!this.hasColumn('runs', 'shared')) {
    this.db.exec('ALTER TABLE runs ADD COLUMN shared INTEGER NOT NULL DEFAULT 0')
  }
  this.db.exec(SHARED_RUN_COORDINATORS_SQL)
}
