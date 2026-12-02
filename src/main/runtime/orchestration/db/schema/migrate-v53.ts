import type { OrchestrationDb } from '../orchestration-db'

/** The local chat session waiting on an open outgoing bot request, cleared once it settles. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  if (!this.hasColumn('bot_requests', 'open_from_session')) {
    this.db.exec('ALTER TABLE bot_requests ADD COLUMN open_from_session TEXT')
  }
  this.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_bot_requests_open_from_session
      ON bot_requests(open_from_session) WHERE open_from_session IS NOT NULL;
  `)
}
