import type Database from '../../../sqlite/sync-database'
import { clearSuccessor } from './agent-session-sender-identity-revision'
import type { AgentSessionStoreState } from './agent-session-store-state'

export const AGENT_SESSION_PREDECESSOR_IDS = `SELECT session_id FROM agent_session_records
    WHERE CASE WHEN json_valid(record_json) THEN json_extract(record_json, '$.conversationCommand.replacementSessionId') END = ?`
let predecessorWork = { seeks: 0, rows: 0 }

/** Every saved record whose clear command names this session, any phase, through the clear
 *  successor index: candidates for callers to validate, never proof of a committed clear. */
export function agentSessionRecordPredecessorIds(
  db: Database.Database,
  sessionId: string
): string[] {
  const rows = db.prepare(AGENT_SESSION_PREDECESSOR_IDS).all(sessionId)
  predecessorWork = { seeks: predecessorWork.seeks + 1, rows: predecessorWork.rows + rows.length }
  return rows.flatMap((row) => (typeof row.session_id === 'string' ? [row.session_id] : []))
}

/** Reverse /clear edges, loaded once and kept by committed record changes. */
export class AgentSessionClearIndex {
  private readonly predecessors = new Map<string, Set<string>>()

  constructor(state: AgentSessionStoreState) {
    for (const record of state.records.values()) {
      this.add(record.sessionId, clearSuccessor(record))
    }
    for (const { conversation } of state.unreadableRecords.values()) {
      if (conversation) {
        this.add(conversation.sessionId, clearSuccessor(conversation))
      }
    }
  }

  list(sessionId: string): string[] {
    return [...(this.predecessors.get(sessionId) ?? [])]
  }

  applyCommitted(
    before: AgentSessionStoreState,
    after: AgentSessionStoreState,
    records: { upsert: readonly (readonly [string, string])[]; remove: readonly string[] }
  ): void {
    for (const sessionId of [...records.upsert.map(([id]) => id), ...records.remove]) {
      const oldSuccessor = clearSuccessor(
        before.records.get(sessionId) ?? before.unreadableRecords.get(sessionId)?.conversation
      )
      const newSuccessor = clearSuccessor(
        after.records.get(sessionId) ?? after.unreadableRecords.get(sessionId)?.conversation
      )
      if (oldSuccessor === newSuccessor) {
        continue
      }
      if (oldSuccessor !== null) {
        const ids = this.predecessors.get(oldSuccessor)
        ids?.delete(sessionId)
        if (ids?.size === 0) {
          this.predecessors.delete(oldSuccessor)
        }
      }
      this.add(sessionId, newSuccessor)
    }
  }

  private add(sessionId: string, successor: string | null): void {
    if (successor !== null) {
      const ids = this.predecessors.get(successor) ?? new Set<string>()
      ids.add(sessionId)
      this.predecessors.set(successor, ids)
    }
  }
}
