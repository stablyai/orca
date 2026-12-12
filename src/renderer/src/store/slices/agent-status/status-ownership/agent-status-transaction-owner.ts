import type { AppState } from '../../../types'
import { NOOP_AGENT_PROJECTION_COMMIT } from '../projection/agent-status-projection'
import { AcceptedAgentStatuses } from './accepted-agent-statuses'

export type StagedAgentStatusDraft = {
  readonly statuses: AcceptedAgentStatuses
  readonly projectionChanged: boolean
  readonly isFresh: () => boolean
  readonly commit: () => void
}

function normalizeAgentStatuses(
  current: AppState,
  next: AppState
): { statuses: AcceptedAgentStatuses; fullResync: boolean } {
  const incoming = next.agentStatusByPaneKey
  const currentStatuses = current.agentStatusByPaneKey
  // Any non-real handle (including Proxies) or different owner triggers a full resync into a genuine instance.
  const fullResync = !AcceptedAgentStatuses.sameOwner(incoming, currentStatuses)
  if (fullResync) {
    next.agentStatusByPaneKey = currentStatuses.replace([
      ...Array.from(currentStatuses.keys(), (key) => [key, null] as const),
      ...incoming
    ])
  } else if (
    incoming !== currentStatuses &&
    !incoming.hasPendingChanges() &&
    incoming.commitSeq < currentStatuses.commitSeq
  ) {
    // Normalize strictly older committed same-owner handles so revisions never move backwards.
    next.agentStatusByPaneKey = currentStatuses
  }
  return { statuses: next.agentStatusByPaneKey, fullResync }
}

/** Agent statuses and their projection publish before the root write and notify after it. */
export function createAgentStatusTransactionOwner() {
  return {
    initialize(state: AppState): AppState {
      state.agentStatusByPaneKey.projection.prepare(state, [])()
      return captureAgentStatusView(state)
    },
    stage(current: AppState, next: AppState): StagedAgentStatusDraft {
      const unwrapped = AcceptedAgentStatuses.unwrap(next.agentStatusByPaneKey)
      if (unwrapped !== null && unwrapped !== next.agentStatusByPaneKey) {
        next.agentStatusByPaneKey = unwrapped
      }
      const incoming = next.agentStatusByPaneKey
      const isIncomingFresh = AcceptedAgentStatuses.captureTrustedFreshness(incoming)
      const { statuses, fullResync } = normalizeAgentStatuses(current, next)
      const isStagedFresh = AcceptedAgentStatuses.captureTrustedFreshness(statuses)
      const preparedStatuses = AcceptedAgentStatuses.prepareTrusted(
        statuses,
        current.agentStatusByPaneKey
      )
      const preparedProjection = statuses.projection.prepare(
        next,
        statuses.changes(),
        statuses.refreshKeys,
        fullResync
      )
      return {
        statuses,
        projectionChanged: preparedProjection !== NOOP_AGENT_PROJECTION_COMMIT,
        isFresh: () => isIncomingFresh() && isStagedFresh(),
        commit: () => {
          preparedProjection()
          preparedStatuses()
        }
      }
    },
    notify(statuses: AcceptedAgentStatuses): void {
      statuses.projection.notify()
    }
  }
}

export function captureAgentStatusView(state: AppState): AppState {
  const captured = { ...state, agentStatusByPaneKey: state.agentStatusByPaneKey.capture() }
  return captured
}
