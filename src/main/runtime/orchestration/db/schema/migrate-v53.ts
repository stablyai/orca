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
      conversation_id TEXT,
      wake_message_id TEXT,
      confirming INTEGER,
      completed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_parent
      ON bot_request_delegations(parent_id, completed);
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_peer
      ON bot_request_delegations(conversation_id) WHERE conversation_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_request_delegations_wake
      ON bot_request_delegations(wake_message_id) WHERE wake_message_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_confirming
      ON bot_request_delegations(confirming) WHERE confirming = 1;
  `)
}
