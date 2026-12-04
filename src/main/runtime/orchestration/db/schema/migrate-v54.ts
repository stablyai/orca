import type { OrchestrationDb } from '../orchestration-db'

export function migrateV54(this: OrchestrationDb, current: number): void {
  if (current >= 54) {
    return
  }
  if (!this.hasColumn('tasks', 'model')) {
    this.db.exec('ALTER TABLE tasks ADD COLUMN model TEXT')
  }
  if (!this.hasColumn('tasks', 'effort')) {
    this.db.exec('ALTER TABLE tasks ADD COLUMN effort TEXT')
  }
}
