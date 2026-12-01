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
  private readonly latestPredecessor = new Map<string, string>()

  constructor(private readonly predecessors: Map<string, Set<string>>) {
    for (const [successor, ids] of predecessors) {
      let last: string | undefined
      for (const id of ids) {
        last = id
      }
      if (last !== undefined) {
        this.latestPredecessor.set(successor, last)
      }
    }
  }

  list(sessionId: string): string[] {
    return [...(this.predecessors.get(sessionId) ?? [])]
  }

  latest(sessionId: string): string | null {
    return this.latestPredecessor.get(sessionId) ?? null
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
        if (!ids || ids.size === 0) {
          this.predecessors.delete(oldSuccessor)
          this.latestPredecessor.delete(oldSuccessor)
        } else if (this.latestPredecessor.get(oldSuccessor) === sessionId) {
          let last: string | undefined
          for (const id of ids) {
            last = id
          }
          if (last !== undefined) {
            this.latestPredecessor.set(oldSuccessor, last)
          }
        }
      }
      if (newSuccessor !== null) {
        addClearPredecessor(this.predecessors, sessionId, newSuccessor)
        this.latestPredecessor.set(newSuccessor, sessionId)
      }
    }
  }
}

function addClearPredecessor(
  predecessors: Map<string, Set<string>>,
  sessionId: string,
  successor: string | null
): void {
  if (successor !== null) {
    const ids = predecessors.get(successor) ?? new Set<string>()
    ids.add(sessionId)
    predecessors.set(successor, ids)
  }
}

/** Collect as journal rows are decoded, with unreadable observations after readable rows. */
export function collectClearPredecessors() {
  const readable = new Map<string, Set<string>>()
  const unreadable = new Map<string, string>()
  return {
    add(state: AgentSessionStoreState, id: string) {
      addClearPredecessor(readable, id, clearSuccessor(state.records.get(id)))
      const successor = clearSuccessor(state.unreadableRecords.get(id)?.conversation)
      if (successor !== null) {
        unreadable.set(id, successor)
      }
    },
    finish() {
      for (const [id, successor] of unreadable) {
        addClearPredecessor(readable, id, successor)
      }
      return readable
    }
  }
}
