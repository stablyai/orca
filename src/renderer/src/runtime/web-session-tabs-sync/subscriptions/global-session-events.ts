import { hostSnapshotAffirmsWorktreeContents } from '../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { carryBrowserInitializationReceipt } from '../tab-projection/browser-initialization-presentation'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isRuntimeSubscriptionReplayResponse } from '../../../../../shared/remote-runtime/rpc/runtime-subscription-replay'
import { useAppStore } from '../../../store/index'
import { recoverMirroredTerminalOrphansBeforeApply } from '../terminal-handles/mirror-terminal-orphan-recovery'
import { sessionTabsFreshnessKey, acceptReplayedWebSessionTabsSnapshot } from '../state'
import { shouldApplyRecoveredWebSessionTabsSnapshot } from '../tracking/tracking'
import { decideWebSessionTabsSnapshot } from '../tracking/tracking-decisions'

import {
  acceptSessionTabsRuntimeId,
  getSessionTabsRuntimeIdFromResponse,
  isRetiredSessionTabsPublicationEpoch
} from '../tracking/publisher-identity-fences'
import { scheduleRetiredEpochCensus } from '../tracking/retired-epoch-census'
import { recordReceivedSessionTabsStreamFrame } from '../tracking/received-agent-sender-publications'
import { createWebSessionTabsSnapshotPatch } from '../snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '../snapshots/store-patch'
import {
  hostSessionMirrorSettleForPatchlessFrame,
  type HostSessionMirrorSettle
} from '../hydration/mirror-settle'
import { handleGlobalSessionInventoryEvent } from './global-session-inventory-event'
import type { VisibilityResumeCoordinator } from '../visibility-resume/visibility-resume-coordinator'

export type GlobalSessionEventArgs = {
  environmentId: string
  expectedEnvironmentConnectionGeneration: number
  expectedEnvironmentPairingRevision?: number
  expectedTrackingGeneration: number
  visibilityGeneration: number
  /** A hidden window's wake opened this stream for an agent's attention: when it was hidden. */
  wakeHiddenSinceMs?: number
  isCurrent: () => boolean
  onProcessed?: (worktreeId?: string) => void
  event: unknown
  response: RuntimeRpcResponse<unknown>
  awaitingVisibilityResumeInventory: { value: boolean }
  coordinator: VisibilityResumeCoordinator
}

export function handleGlobalSessionEvent(args: GlobalSessionEventArgs): void {
  const {
    environmentId,
    expectedEnvironmentConnectionGeneration,
    expectedEnvironmentPairingRevision,
    expectedTrackingGeneration,
    visibilityGeneration,
    isCurrent,
    response,
    awaitingVisibilityResumeInventory,
    coordinator
  } = args
  if (!isCurrent()) {
    return
  }
  if (response.ok === false) {
    console.warn('[web-session-tabs-sync] global subscription failed:', response.error.message)
    return
  }
  const runtimeId = getSessionTabsRuntimeIdFromResponse(response)
  if (runtimeId && !acceptSessionTabsRuntimeId(environmentId, runtimeId)) {
    return
  }
  const event = args.event as
    | (RuntimeMobileSessionTabsResult & { type: 'snapshot' | 'updated' })
    | { type: 'snapshots'; snapshots: RuntimeMobileSessionTabsResult[]; authoritative?: boolean }
    | { type: 'end' }
  const replayed = isRuntimeSubscriptionReplayResponse(response)
  if (event.type === 'snapshots') {
    handleGlobalSessionInventoryEvent({
      environmentId,
      expectedEnvironmentConnectionGeneration,
      expectedEnvironmentPairingRevision,
      expectedTrackingGeneration,
      visibilityGeneration,
      wakeHiddenSinceMs: args.wakeHiddenSinceMs,
      isCurrent,
      event,
      onProcessed: args.onProcessed,
      replayed,
      runtimeId,
      awaitingVisibilityResumeInventory,
      coordinator
    })
    return
  }
  if (event.type !== 'snapshot' && event.type !== 'updated') {
    return
  }
  const recoveryOptions = {
    expectedEnvironmentPairingRevision,
    expectedRuntimeId: runtimeId,
    getCurrentState: () => useAppStore.getState()
  }
  const receivedFrame = recordReceivedSessionTabsStreamFrame(
    environmentId,
    event,
    runtimeId,
    recoveryOptions
  )
  coordinator.recordSnapshotReceipt(environmentId, event, receivedFrame, runtimeId)
  if (
    isRetiredSessionTabsPublicationEpoch(
      sessionTabsFreshnessKey(environmentId, event.worktree),
      event.publicationEpoch
    )
  ) {
    // Why: the fence drops this frame; only the host's census can say whether its publisher lives.
    scheduleRetiredEpochCensus(
      {
        environmentId,
        expectedEnvironmentPairingRevision,
        isCurrent,
        applySnapshot: (snapshot, censusResponse) => {
          const event = { ...snapshot, type: 'snapshot' as const }
          carryBrowserInitializationReceipt(snapshot, event)
          handleGlobalSessionEvent({
            ...args,
            wakeHiddenSinceMs: undefined,
            event,
            response: censusResponse
          })
        }
      },
      event.worktree,
      event.publicationEpoch
    )
  }
  let settleHydration: HostSessionMirrorSettle | null = null
  void recoverMirroredTerminalOrphansBeforeApply(
    useAppStore.getState(),
    event,
    environmentId,
    recoveryOptions
  )
    .then((recovered) => {
      if (
        !isCurrent() ||
        !recovered ||
        !shouldApplyRecoveredWebSessionTabsSnapshot(
          environmentId,
          recovered,
          receivedFrame,
          runtimeId
        ) ||
        !coordinator.shouldApplySnapshot(environmentId, recovered, receivedFrame, runtimeId)
      ) {
        return
      }
      if (replayed) {
        acceptReplayedWebSessionTabsSnapshot(environmentId, recovered.worktree)
      }
      const decision = decideWebSessionTabsSnapshot(recovered, environmentId, runtimeId)
      if (decision.apply) {
        settleHydration = applyWebSessionTabsStorePatch(
          createWebSessionTabsSnapshotPatch(recovered, environmentId),
          {
            frames: [
              {
                environmentId,
                worktreeId: recovered.worktree,
                source: recovered,
                decision,
                expectedEnvironmentConnectionGeneration,
                expectedEnvironmentPairingRevision,
                expectedTrackingGeneration
              }
            ]
          },
          recovered,
          replayed
            ? false
            : args.wakeHiddenSinceMs !== undefined
              ? {
                  wakeHiddenSinceMs: args.wakeHiddenSinceMs,
                  ...(event.type === 'updated' ? { live: true } : {})
                }
              : event.type === 'updated'
        )
        coordinator.recordSnapshot(environmentId, recovered, receivedFrame, runtimeId)
      } else {
        settleHydration = hostSessionMirrorSettleForPatchlessFrame(
          decision,
          environmentId,
          recovered.worktree,
          {
            connectionGeneration: expectedEnvironmentConnectionGeneration,
            pairingRevision: expectedEnvironmentPairingRevision,
            trackingGeneration: expectedTrackingGeneration
          }
        )
      }
      if (hostSnapshotAffirmsWorktreeContents(recovered)) {
        args.onProcessed?.(recovered.worktree)
      }
    })
    .catch((error) => {
      if (isCurrent()) {
        console.warn('[web-session-tabs-sync] snapshot recovery failed:', error)
      }
    })
    .finally(() => {
      if (isCurrent()) {
        settleHydration?.()
      }
    })
}
