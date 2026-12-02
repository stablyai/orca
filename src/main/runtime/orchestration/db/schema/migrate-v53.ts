import type { OrchestrationDb } from '../orchestration-db'

/** Active-only open-hold table for local outgoing bot requests and unsettled handoffs.
 *  Empty on upgrade (zero scan of historical `bot_requests`), rows deleted once settled. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  this.db.exec(`
    CREATE TABLE IF NOT EXISTS bot_request_open_holds (
      message_id        TEXT PRIMARY KEY,
      from_session      TEXT,
      open_sequence     INTEGER,
      from_bot_id       TEXT,
      handoff_to_bot    TEXT,
      handoff_taken_by  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bot_request_open_holds_session
      ON bot_request_open_holds(from_session, open_sequence DESC)
      WHERE from_session IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_bot_request_open_holds_from_bot
      ON bot_request_open_holds(from_bot_id)
      WHERE from_session IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_bot_request_open_holds_handoff_bot
      ON bot_request_open_holds(handoff_to_bot)
      WHERE handoff_to_bot IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_bot_request_open_holds_handoff_taker
      ON bot_request_open_holds(handoff_taken_by)
      WHERE handoff_taken_by IS NOT NULL;
  `)
}
