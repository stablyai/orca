import type { AppState } from '../../../types'
import { NOOP_AGENT_PROJECTION_COMMIT } from '../projection/agent-status-projection'
import type { AcceptedAgentStatuses } from './accepted-agent-statuses'
import {
  captureRegisteredDraftFreshness,
  getChangesDraftFreshness,
  getIteratorDraftFreshness,
  getPreparedCommitFreshness
} from './accepted-agent-status-commit'

export type StagedAgentStatusDraft = {
  readonly statuses: AcceptedAgentStatuses
  readonly projectionChanged: boolean
  readonly isFresh: () => boolean
  readonly commit: () => void
}

function drainIterator<T>(iterator: Iterator<T>): T[] {
  // Capture next once per ES GetIterator semantics so stateful next getters are not re-invoked per step.
  const next = iterator.next
  const items: T[] = []
  for (let step = next.call(iterator); !step.done; step = next.call(iterator)) {
    items.push(step.value)
  }
  return items
}

function normalizeAgentStatuses(
  current: AppState,
  next: AppState
): {
  statuses: AcceptedAgentStatuses
  fullResync: boolean
  isIncomingFresh: (() => boolean) | null
} {
  const incoming = next.agentStatusByPaneKey
  const currentStatuses = current.agentStatusByPaneKey
  let isIncomingFresh = captureRegisteredDraftFreshness(incoming)
  const fullResync = !incoming.sharesOwner(currentStatuses)
  if (fullResync) {
    const incomingEntries =
      isIncomingFresh !== null
        ? Array.from(incoming)
        : (() => {
            const iterator = incoming[Symbol.iterator]()
            isIncomingFresh = getIteratorDraftFreshness(iterator)
            return drainIterator(iterator)
          })()
    next.agentStatusByPaneKey = currentStatuses.replace([
      ...Array.from(currentStatuses.keys(), (key) => [key, null] as const),
      ...incomingEntries
    ])
  } else if (
    incoming !== currentStatuses &&
    !incoming.hasPendingChanges() &&
    incoming.commitSeq < currentStatuses.commitSeq
  ) {
    // Normalize strictly older committed same-owner handles so revisions never move backwards.
    next.agentStatusByPaneKey = currentStatuses
  }
  return { statuses: next.agentStatusByPaneKey, fullResync, isIncomingFresh }
}

/** Agent statuses and their projection publish before the root write and notify after it. */
export function createAgentStatusTransactionOwner() {
  return {
    initialize(state: AppState): AppState {
      state.agentStatusByPaneKey.projection.prepare(state, [])()
      return captureAgentStatusView(state)
    },
    stage(current: AppState, next: AppState): StagedAgentStatusDraft {
      const { statuses, fullResync, isIncomingFresh } = normalizeAgentStatuses(current, next)
      const preparedStatuses = statuses.prepare(current.agentStatusByPaneKey)
      const changes = statuses.changes()
      const isPreparedFresh =
        getPreparedCommitFreshness(preparedStatuses) ?? getChangesDraftFreshness(changes)
      const preparedProjection = statuses.projection.prepare(
        next,
        changes,
        statuses.refreshKeys,
        fullResync
      )
      return {
        statuses,
        projectionChanged: preparedProjection !== NOOP_AGENT_PROJECTION_COMMIT,
        isFresh: () => (isIncomingFresh ? isIncomingFresh() : true) && isPreparedFresh(),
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
