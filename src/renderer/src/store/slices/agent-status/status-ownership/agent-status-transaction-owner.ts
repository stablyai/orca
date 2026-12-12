import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AppState } from '../../../types'
import { NOOP_AGENT_PROJECTION_COMMIT } from '../projection/agent-status-projection'
import type { AcceptedAgentStatuses } from './accepted-agent-statuses'
import {
  capturePreparedDraftCommits,
  captureRegisteredDraftFreshness,
  getDirectCommitFreshness,
  getIteratorDraftFreshness,
  getRegisteredStatusHandle,
  runCheckedStatusCommit
} from './accepted-agent-status-commit'

export type StagedAgentStatusDraft = {
  readonly statuses: AcceptedAgentStatuses
  readonly projectionChanged: boolean
  readonly isFresh: () => boolean
  /** Returns the committed owner sequence number, or null without mutating if a wrapped or re-entrant commit detects stale state. */
  readonly commit: (isRootFresh: () => boolean) => number | null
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
            // Use native iteration over the acquired iterator (captures next once, never touches next.call, preserves ES iterator protocol).
            return Array.from({ [Symbol.iterator]: () => iterator })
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
  let storeOwnerRows: Map<string, AgentStatusEntry> | null = null
  // Trusted commit sequence per published handle so post-commit reconciliation never invokes proxy commitSeq getters.
  const committedSeqByHandle = new WeakMap<object, number>()
  return {
    initialize(state: AppState): AppState {
      storeOwnerRows = getRegisteredStatusHandle(state.agentStatusByPaneKey)?.rows ?? null
      committedSeqByHandle.set(state.agentStatusByPaneKey, 0)
      state.agentStatusByPaneKey.projection.prepare(state, [])()
      const captured = captureAgentStatusView(state)
      committedSeqByHandle.set(captured.agentStatusByPaneKey, 0)
      return captured
    },
    committedSeqOf(statuses: AcceptedAgentStatuses): number {
      return (
        committedSeqByHandle.get(statuses) ??
        getRegisteredStatusHandle(statuses)?.internal.commitSeq ??
        0
      )
    },
    stage(current: AppState, next: AppState): StagedAgentStatusDraft {
      const ownerRows =
        getRegisteredStatusHandle(current.agentStatusByPaneKey)?.rows ?? storeOwnerRows
      const baseCommitSeq =
        committedSeqByHandle.get(current.agentStatusByPaneKey) ??
        getRegisteredStatusHandle(current.agentStatusByPaneKey)?.internal.commitSeq ??
        0
      const { statuses, fullResync, isIncomingFresh } = normalizeAgentStatuses(current, next)
      const {
        result: preparedStatuses,
        maxInternalId,
        stagedCommits
      } = capturePreparedDraftCommits(() => statuses.prepare(current.agentStatusByPaneKey))
      const isPreparedFresh = getDirectCommitFreshness(preparedStatuses)
      const preparedProjection = statuses.projection.prepare(
        next,
        statuses.changes(),
        statuses.refreshKeys,
        fullResync
      )
      return {
        statuses,
        projectionChanged: preparedProjection !== NOOP_AGENT_PROJECTION_COMMIT,
        isFresh: () => (isIncomingFresh ? isIncomingFresh() : true) && isPreparedFresh(),
        commit: (isRootFresh) => {
          const seq = runCheckedStatusCommit({
            ownerRows,
            maxInternalId,
            stagedCommits,
            baseCommitSeq,
            commitStatuses: preparedStatuses,
            commitProjection: preparedProjection,
            isRootFresh
          })
          if (seq !== null) {
            committedSeqByHandle.set(statuses, seq)
          }
          return seq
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
