import type { AppState } from '../../../types'
import { NOOP_AGENT_PROJECTION_COMMIT } from '../projection/agent-status-projection'
import type { AcceptedAgentStatuses } from './accepted-agent-statuses'

export type StagedAgentStatusDraft = {
  readonly statuses: AcceptedAgentStatuses
  readonly projectionChanged: boolean
  readonly commitProjection: () => void
  readonly commitFinalize: () => void
}

function normalizeAgentStatuses(
  current: AppState,
  next: AppState
): { statuses: AcceptedAgentStatuses; fullResync: boolean } {
  const fullResync = !next.agentStatusByPaneKey.sharesOwner(current.agentStatusByPaneKey)
  if (fullResync) {
    const incoming = next.agentStatusByPaneKey
    next.agentStatusByPaneKey = current.agentStatusByPaneKey.replace([
      ...Array.from(current.agentStatusByPaneKey.keys(), (key) => [key, null] as const),
      ...incoming
    ])
  } else if (
    next.agentStatusByPaneKey !== current.agentStatusByPaneKey &&
    !next.agentStatusByPaneKey.hasPendingChanges() &&
    next.agentStatusByPaneKey.commitSeq < current.agentStatusByPaneKey.commitSeq
  ) {
    // Normalize strictly older committed same-owner handles so revisions never move backwards, while preserving freshly committed handles.
    next.agentStatusByPaneKey = current.agentStatusByPaneKey
  }
  return { statuses: next.agentStatusByPaneKey, fullResync }
}

/** Agent statuses and their projection publish before the root write and notify after it. */
export function createAgentStatusTransactionOwner() {
  return {
    initialize(state: AppState): AppState {
      const staged = state.agentStatusByPaneKey.projection.prepareStaged(state, [])
      staged.commitProjection()
      staged.commitTransitions()
      return captureAgentStatusView(state)
    },
    stage(current: AppState, next: AppState): StagedAgentStatusDraft {
      const { statuses, fullResync } = normalizeAgentStatuses(current, next)
      const preparedStatuses = statuses.prepare(current.agentStatusByPaneKey)
      const preparedProjection = statuses.projection.prepareStaged(
        next,
        statuses.changes(),
        statuses.refreshKeys,
        fullResync
      )
      return {
        statuses,
        projectionChanged: preparedProjection.commitProjection !== NOOP_AGENT_PROJECTION_COMMIT,
        commitProjection: preparedProjection.commitProjection,
        commitFinalize: () => {
          preparedProjection.commitTransitions()
          preparedStatuses()
        }
      }
    },
    /** Rebuild all projection tables cleanly after a re-entrant write interrupted an outer commit. */
    reconcile(current: AppState, next: AppState): StagedAgentStatusDraft {
      const { statuses } = normalizeAgentStatuses(current, next)
      const liveChanges = statuses.changes()
      const preparedStatuses = statuses.prepare(current.agentStatusByPaneKey)
      const commitProjection = statuses.projection.reconcile(next, liveChanges)
      return {
        statuses,
        projectionChanged: true,
        commitProjection,
        commitFinalize: preparedStatuses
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
