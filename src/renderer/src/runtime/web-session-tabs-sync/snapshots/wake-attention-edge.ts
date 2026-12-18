import {
  pickHostTurnEnd,
  pickParsedAgentStatusPayload,
  type AgentStatusEntry
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'

export const ATTENTION_HOLD_MS = 10_000

export type MirrorCompletionNotification = boolean | 'bootstrap' | 'replay' | 'background-update'
type Edge = NonNullable<TerminalAgentAttentionEvent['edge']>
type EdgeFields = Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'turnEndedAt'>

export function attentionStamp(row: EdgeFields): number | undefined {
  if (row.state === 'done') {
    return row.turnEndedAt
  }
  return row.state === 'waiting' || row.state === 'blocked' ? row.stateStartedAt : undefined
}

export function isWakeAttentionEdge(prior: EdgeFields | undefined, next: EdgeFields): boolean {
  const stamp = attentionStamp(next)
  return stamp !== undefined && (prior?.state !== next.state || attentionStamp(prior) !== stamp)
}

export function matchesAttentionEdge(row: EdgeFields, edge: Edge): boolean {
  return (
    edge.phase === (row.state === 'done' ? 'done' : 'needs-you') && attentionStamp(row) === edge.at
  )
}

// Workspace notices have no pane id. Only a unique timestamp can identify an edge.
export function newestDistinctAttentionRows(rows: Iterable<AgentStatusEntry>): AgentStatusEntry[] {
  const byStamp = new Map<number, AgentStatusEntry | undefined>()
  for (const row of rows) {
    const at = attentionStamp(row)
    if (at !== undefined) {
      byStamp.set(at, byStamp.has(at) ? undefined : row)
    }
  }
  return [...byStamp.entries()].sort(([a], [b]) => b - a).flatMap(([, row]) => (row ? [row] : []))
}

export function mirrorNotificationPayload(row: AgentStatusEntry, turnCompletedAt?: number) {
  return {
    ...pickParsedAgentStatusPayload(row),
    ...(turnCompletedAt !== undefined ? { turnCompletedAt } : {}),
    ...(row.programStatus ? { programStatus: row.programStatus } : {}),
    stateStartedAt: row.stateStartedAt,
    ...pickHostTurnEnd(row)
  }
}
