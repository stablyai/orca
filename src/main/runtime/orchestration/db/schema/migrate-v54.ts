import type { OrchestrationDb } from '../orchestration-db'

export function migrateV54(this: OrchestrationDb, current: number): void {
  if (current < 54) {
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_bot_requests_awaiting_handoff
      ON bot_requests(taken_by) WHERE purpose = 'handoff' AND awaiting = 1`)
  }
}
