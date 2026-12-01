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
      peer_environment_id TEXT,
      peer_fingerprint TEXT,
      delivery TEXT,
      retry_at INTEGER,
      completed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_parent
      ON bot_request_delegations(parent_id, completed);
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_peer
      ON bot_request_delegations(peer_environment_id, peer_fingerprint)
      WHERE peer_environment_id IS NOT NULL AND completed = 0;
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_local_open
      ON bot_request_delegations(child_id) WHERE conversation_id IS NULL AND completed = 0;
    CREATE INDEX IF NOT EXISTS idx_bot_request_delegations_delivery
      ON bot_request_delegations(peer_environment_id, peer_fingerprint, retry_at)
      WHERE delivery IS NOT NULL;
    CREATE TABLE IF NOT EXISTS bot_request_delegation_wakes (
      message_id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL
    );
  `)
}
