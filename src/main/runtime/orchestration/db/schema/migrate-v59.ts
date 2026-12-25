import type { OrchestrationDb } from '../orchestration-db'

export function migrateV59(this: OrchestrationDb, current: number): void {
  if (current >= 59) {
    return
  }
  for (const column of ['model', 'effort', 'speed']) {
    if (!this.hasColumn('tasks', column)) {
      this.db.exec(`ALTER TABLE tasks ADD COLUMN ${column} TEXT`)
    }
  }
}
