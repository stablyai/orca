import {
  isAgentSessionPastConversation,
  type AgentSessionPastConversation
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'

export type AgentSessionPastConversationRows = [
  sessionId: string,
  added: AgentSessionPastConversation[]
][]

/** Connections whose table is damaged: it stays as it is, and no link is read or saved. */
const damaged = new WeakSet<Database.Database>()

export function canSaveAgentSessionPastConversations(db: Database.Database): boolean {
  return !damaged.has(db)
}

/** Own rows, so a record save never carries the list. Older builds ignore the table. */
export function ensureAgentSessionPastConversationsTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_session_past_conversations (
    session_id TEXT NOT NULL, provider TEXT NOT NULL, native_id TEXT NOT NULL,
    PRIMARY KEY (session_id, provider, native_id))`)
}

/** An older build deletes a chat without its rows here. */
export function dropOrphanAgentSessionPastConversations(db: Database.Database): void {
  if (damaged.has(db)) {
    return
  }
  db.exec(`DELETE FROM agent_session_past_conversations
    WHERE session_id NOT IN (SELECT session_id FROM agent_session_records)`)
}

function readSavedLinks(db: Database.Database): SqliteRow[] {
  const columns = db
    .prepare(`SELECT "notnull" AND dflt_value IS NULL
        AND name NOT IN ('session_id', 'provider', 'native_id') AS blocksInsert
      FROM pragma_table_info('agent_session_past_conversations')`)
    .all()
  // A read-only open of another build's database may lack the table.
  if (columns.length === 0) {
    return []
  }
  // Reports a bad page as a row; reading one instead would fail the whole transaction.
  const check = db.pragma('quick_check(agent_session_past_conversations)', { simple: true })
  if (check !== 'ok' || columns.some(({ blocksInsert }) => blocksInsert)) {
    throw new Error('agent_session_past_conversations_damaged')
  }
  return db
    .prepare(`SELECT session_id AS sessionId, provider, native_id AS nativeId
      FROM agent_session_past_conversations ORDER BY rowid`)
    .all()
}

/** Every chat's past conversations, oldest first. A damaged table costs the links, never the chats. */
export function readAgentSessionPastConversations(
  db: Database.Database
): Map<string, AgentSessionPastConversation[]> {
  const past = new Map<string, AgentSessionPastConversation[]>()
  let rows: SqliteRow[] = []
  try {
    rows = readSavedLinks(db)
  } catch {
    damaged.add(db)
  }
  for (const { sessionId, provider, nativeId } of rows) {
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
  if (damaged.has(db)) {
    return
  }
  for (const [sessionId, pairs] of added) {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO agent_session_past_conversations (session_id, provider, native_id) VALUES (?,?,?)'
    )
    pairs.forEach(({ provider, nativeId }) => insert.run(sessionId, provider, nativeId))
  }
  for (const sessionId of removed) {
    db.prepare('DELETE FROM agent_session_past_conversations WHERE session_id=?').run(sessionId)
  }
}
