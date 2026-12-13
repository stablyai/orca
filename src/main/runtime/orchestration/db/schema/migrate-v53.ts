import type { OrchestrationDb } from '../orchestration-db'

/** Server-side brief fetch proof and optional dispatch-scoped brief context for `orchestration brief`. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  for (const column of ['brief_fetched_at', 'brief_context'] as const) {
    if (!this.hasColumn('dispatch_contexts', column)) {
      this.db.exec(`ALTER TABLE dispatch_contexts ADD COLUMN ${column} TEXT`)
    }
  }
}
