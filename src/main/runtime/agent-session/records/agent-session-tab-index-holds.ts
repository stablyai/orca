import type Database from '../../../sqlite/sync-database'
import { readAgentSessionBackgroundMeta } from './agent-session-background-meta'
import { AGENT_SESSION_TABS_RECORDED } from './agent-session-record-rows'

/** Whether the saved tab index may hold this chat: unrecorded, its tab, or open in the background. */
export function agentSessionTabIndexMayHold(db: Database.Database, sessionId: string): boolean {
  return (
    db
      .prepare('SELECT 1 AS present FROM agent_session_store_meta WHERE key = ?')
      .get(AGENT_SESSION_TABS_RECORDED) === undefined ||
    db
      .prepare('SELECT 1 AS present FROM agent_session_tabs WHERE session_id = ? LIMIT 1')
      .get(sessionId) !== undefined ||
    readAgentSessionBackgroundMeta(db).ids.includes(sessionId)
  )
}
