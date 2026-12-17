import {
  pickHostTurnEnd,
  pickParsedAgentStatusPayload,
  type AgentStatusEntry
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { HostSessionMirrorPatchFrame } from '../hydration/mirror-settle'

export const ATTENTION_HOLD_MS = 10_000

export type MirrorCompletionNotification = boolean | 'bootstrap' | 'replay' | 'background-update'
type Edge = NonNullable<TerminalAgentAttentionEvent['edge']>
type EdgeFields = Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'turnEndedAt'>

function attentionStamp(row: EdgeFields): number | undefined {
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

// A quiet pane's last update may itself be hours old. Compare the whole inventory on the host clock.
export function latestHostObservation(
  frames: readonly HostSessionMirrorPatchFrame[],
  environmentId: string
): number {
  let latest = -Infinity
  for (const frame of frames) {
    if (frame.environmentId !== environmentId || !frame.source) {
      continue
    }
    latest = Math.max(latest, frame.source.tabListChangedAt ?? -Infinity)
    for (const tab of frame.source.tabs) {
      if (tab.type === 'terminal' && tab.agentStatus) {
        const row = tab.agentStatus
        latest = Math.max(
          latest,
          row.updatedAt,
          row.stateStartedAt,
          row.evidenceObservedAt ?? -Infinity,
          row.turnEndedAt ?? -Infinity
        )
      }
    }
  }
  return latest
}

// Match before remapping the host's pane key. Old hosts can attest only one unambiguous newest edge.
export function attentionRow(
  snapshot: RuntimeMobileSessionTabsResult,
  edge: Edge | undefined,
  hostTime: number
): AgentStatusEntry | undefined {
  let newest: AgentStatusEntry | undefined
  let latest = -Infinity
  for (const surface of snapshot.tabs) {
    if (
      surface.type !== 'terminal' ||
      !surface.agentStatus ||
      surface.agentStatus.restoredUnconfirmed
    ) {
      continue
    }
    const row = surface.agentStatus
    if (edge) {
      if (row.paneKey === edge.paneKey && matchesAttentionEdge(row, edge)) {
        return row
      }
      continue
    }
    const at = attentionStamp(row)
    if (at !== undefined && at >= latest && hostTime - at < ATTENTION_HOLD_MS) {
      newest = at === latest ? undefined : row
      latest = at
    }
  }
  return newest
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
