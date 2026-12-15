import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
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

type PredecessorNode = { prev: string | null; next: string | null }
type PredecessorBucket = {
  head: string | null
  tail: string | null
  nodes: Map<string, PredecessorNode>
}

/** Reverse /clear edges, loaded once and kept by committed record changes with O(1) tail updates. */
export class AgentSessionClearIndex {
  private readonly buckets = new Map<string, PredecessorBucket>()

  constructor(predecessors: ReadonlyMap<string, ReadonlySet<string>>) {
    for (const [successor, ids] of predecessors) {
      for (const id of ids) {
        this.append(successor, id)
      }
    }
  }

  list(sessionId: string): string[] {
    const bucket = this.buckets.get(sessionId)
    if (!bucket) {
      return []
    }
    const result: string[] = []
    let current = bucket.head
    while (current !== null) {
      result.push(current)
      current = bucket.nodes.get(current)?.next ?? null
    }
    return result
  }

  latest(sessionId: string): string | null {
    return this.buckets.get(sessionId)?.tail ?? null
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
        this.unlink(oldSuccessor, sessionId)
      }
      if (newSuccessor !== null) {
        this.append(newSuccessor, sessionId)
      }
    }
  }

  private append(successor: string, sessionId: string): void {
    let bucket = this.buckets.get(successor)
    if (!bucket) {
      bucket = { head: null, tail: null, nodes: new Map() }
      this.buckets.set(successor, bucket)
    }
    if (bucket.nodes.has(sessionId)) {
      return
    }
    const prev = bucket.tail
    bucket.nodes.set(sessionId, { prev, next: null })
    if (prev !== null) {
      bucket.nodes.get(prev)!.next = sessionId
    } else {
      bucket.head = sessionId
    }
    bucket.tail = sessionId
  }

  private unlink(successor: string, sessionId: string): void {
    const bucket = this.buckets.get(successor)
    const node = bucket?.nodes.get(sessionId)
    if (!bucket || !node) {
      return
    }
    bucket.nodes.delete(sessionId)
    if (node.prev !== null) {
      bucket.nodes.get(node.prev)!.next = node.next
    } else {
      bucket.head = node.next
    }
    if (node.next !== null) {
      bucket.nodes.get(node.next)!.prev = node.prev
    } else {
      bucket.tail = node.prev
    }
    if (bucket.nodes.size === 0) {
      this.buckets.delete(successor)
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
  const localFolderWorkspaceIds = new Set<string>()
  return {
    add(state: AgentSessionStoreState, id: string) {
      const record = state.records.get(id)
      addClearPredecessor(readable, id, clearSuccessor(record))
      if (
        record?.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.workspaceId.startsWith('folder:')
      ) {
        localFolderWorkspaceIds.add(record.location.workspaceId)
      }
      const successor = clearSuccessor(state.unreadableRecords.get(id)?.conversation)
      if (successor !== null) {
        unreadable.set(id, successor)
      }
    },
    localFolderWorkspaceIds,
    finish() {
      for (const [id, successor] of unreadable) {
        addClearPredecessor(readable, id, successor)
      }
      return readable
    }
  }
}
