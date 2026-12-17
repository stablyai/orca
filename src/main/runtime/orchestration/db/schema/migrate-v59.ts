import type { OrchestrationDb } from '../orchestration-db'
import { SHARED_RUN_COORDINATORS_SQL } from '../runs/shared-run-coordinators'
import { RUN_SENDER_GRANTS_SQL } from '../runs/run-sender-grants'

export function migrateV59(this: OrchestrationDb, current: number): void {
  if (current >= 59) {
    return
  }
  if (!this.hasColumn('runs', 'shared')) {
    this.db.exec('ALTER TABLE runs ADD COLUMN shared INTEGER NOT NULL DEFAULT 0')
  }
  this.db.exec(SHARED_RUN_COORDINATORS_SQL)
  this.db.exec(RUN_SENDER_GRANTS_SQL)
}
