import type { OrchestrationDb } from '../orchestration-db'

/** The local chat session and message sequence waiting on an open outgoing bot request,
 *  cleared once it settles. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  if (!this.hasColumn('bot_requests', 'open_from_session')) {
    this.db.exec('ALTER TABLE bot_requests ADD COLUMN open_from_session TEXT')
  }
  if (!this.hasColumn('bot_requests', 'open_sequence')) {
    this.db.exec('ALTER TABLE bot_requests ADD COLUMN open_sequence INTEGER')
  }
  this.db.exec(`
    DROP INDEX IF EXISTS idx_bot_requests_open_from_session;
    CREATE INDEX IF NOT EXISTS idx_bot_requests_open_from_session
      ON bot_requests(open_from_session, open_sequence DESC)
      WHERE open_from_session IS NOT NULL;
  `)
}
