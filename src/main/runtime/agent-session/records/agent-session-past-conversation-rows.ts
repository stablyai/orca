import {
  isAgentSessionPastConversation,
  type AgentSessionPastConversation
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type Database from '../../../sqlite/sync-database'

export type AgentSessionPastConversationRows = [
  sessionId: string,
  added: AgentSessionPastConversation[]
][]

/** Own rows, so a record save never carries the list. Older builds ignore the table. */
export function ensureAgentSessionPastConversationsTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_session_past_conversations (
    session_id TEXT NOT NULL, provider TEXT NOT NULL, native_id TEXT NOT NULL,
    PRIMARY KEY (session_id, provider, native_id))`)
}

/** An older build deletes a chat without its rows here. */
export function dropOrphanAgentSessionPastConversations(db: Database.Database): void {
  db.exec(`DELETE FROM agent_session_past_conversations
    WHERE session_id NOT IN (SELECT session_id FROM agent_session_records)`)
}

/** Every chat's past conversations, oldest first. */
export function readAgentSessionPastConversations(
  db: Database.Database
): Map<string, AgentSessionPastConversation[]> {
  const past = new Map<string, AgentSessionPastConversation[]>()
  // A read-only open of another build's database may lack the table.
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_session_past_conversations'"
      )
      .get()
  ) {
    return past
  }
  for (const { sessionId, provider, nativeId } of db
    .prepare(`SELECT session_id AS sessionId, provider, native_id AS nativeId
      FROM agent_session_past_conversations ORDER BY rowid`)
    .all()) {
    const pair = { provider, nativeId }
    if (!isAgentSessionPastConversation(pair)) {
      continue
    }
    const list = past.get(String(sessionId))
    if (list) {
      list.push(pair)
    } else {
      past.set(String(sessionId), [pair])
    }
  }
  return past
}

/** The caller holds the transaction that writes and removes these chats' records. */
export function writeAgentSessionPastConversations(
  db: Database.Database,
  added: AgentSessionPastConversationRows,
  removed: readonly string[]
): void {
  for (const [sessionId, pairs] of added) {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO agent_session_past_conversations VALUES (?,?,?)'
    )
    pairs.forEach(({ provider, nativeId }) => insert.run(sessionId, provider, nativeId))
  }
  for (const sessionId of removed) {
    db.prepare('DELETE FROM agent_session_past_conversations WHERE session_id=?').run(sessionId)
  }
}
