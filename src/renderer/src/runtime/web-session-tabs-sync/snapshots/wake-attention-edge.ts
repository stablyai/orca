import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export const ATTENTION_HOLD_MS = 10_000

export type MirrorCompletionNotification = boolean | 'replay' | 'background-update'

type EdgeFields = Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'turnEndedAt'>

function attentionStamp(row: EdgeFields): number | undefined {
  if (row.state === 'done') {
    return row.turnEndedAt
  }
  return row.state === 'waiting' || row.state === 'blocked' ? row.stateStartedAt : undefined
}

export function isWakeAttentionEdge(prior: EdgeFields | undefined, next: EdgeFields): boolean {
  return (
    attentionStamp(next) !== undefined &&
    (prior?.state !== next.state ||
      prior.stateStartedAt !== next.stateStartedAt ||
      prior.turnEndedAt !== next.turnEndedAt)
  )
}

// Match before remapping the host's pane key. Old hosts can attest only one unambiguous newest edge.
export function attentionRow(
  snapshot: RuntimeMobileSessionTabsResult,
  edge: TerminalAgentAttentionEvent['edge']
): AgentStatusEntry | undefined {
  let newest: AgentStatusEntry | undefined
  let latest = -Infinity
  for (const surface of snapshot.tabs) {
    if (surface.type !== 'terminal' || !surface.agentStatus) {
      continue
    }
    const row = surface.agentStatus
    const at = attentionStamp(row)
    if (at === undefined) {
      continue
    }
    if (edge) {
      if (
        row.paneKey === edge.paneKey &&
        edge.phase === (row.state === 'done' ? 'done' : 'needs-you') &&
        at === edge.at
      ) {
        return row
      }
    } else if (at >= latest && row.updatedAt - at < ATTENTION_HOLD_MS) {
      newest = at === latest ? undefined : row
      latest = at
    }
  }
  return newest
}
