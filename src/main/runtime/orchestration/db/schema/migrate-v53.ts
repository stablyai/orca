import type { OrchestrationDb } from '../orchestration-db'

export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  this.db.exec(`
    CREATE TABLE IF NOT EXISTS bot_request_delegations (
      child_id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL,
      parent_taker TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_parent
      ON bot_request_delegations(parent_id, completed);
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_open
      ON bot_request_delegations(child_id) WHERE completed = 0;
    CREATE TABLE IF NOT EXISTS bot_request_delegation_wakes (
      message_id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegation_wakes_parent
      ON bot_request_delegation_wakes(parent_id);
    CREATE INDEX IF NOT EXISTS idx_bot_requests_awaiting_purpose
      ON bot_requests(taken_by, purpose) WHERE awaiting = 1;
  `)
}
