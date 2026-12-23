import {
  isRuntimeSubscriptionReplayResponse,
  tagRuntimeSubscriptionReplayResponse
} from '../../../../../shared/remote-runtime/rpc/runtime-subscription-replay'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { clearWebSessionCloseIntentsForOwner } from '../closing/web-session-close-intent'
import { clearWebSessionFocusIntentsForOwner } from '../navigation/web-session-focus-intent'
import { clearWebSessionReorderIntentsForOwner } from '../navigation/web-session-reorder-intent'
import {
  installWindowVisibilitySubscriptionParking,
  type WindowVisibilitySubscriptionParking,
  type WindowVisibilitySubscriptionSpec
} from '../../rpc/subscriptions/window-visibility-subscription-parking'
import { shouldSyncAllRuntimeSessionTabs } from '../tracking/tracking-decisions'
import {
  getWebSessionTabsTrackingGeneration,
  clearWebSessionTabsTrackingForEnvironment
} from '../tracking/tracking-lifecycle'
import { loadInitialWebSessionTabs } from '../inventory/load-initial'
import { handleGlobalSessionEvent } from './global-session-events'
import { VisibilityResumeCoordinator } from '../visibility-resume/visibility-resume-coordinator'
import type { VisibilityResumeOmission, SessionTabsStreamEvent } from '../state'
import type {
  MirroredRuntimeEnvironment,
  SessionTabsSnapshotHandler
} from '../visibility-resume/visibility-resume-types'
import { isSessionTabsStreamEnd, WEB_SESSION_TABS_VISIBILITY_RESUME_STAGGER_MS } from '../state'
import { subscribeRuntimeEnvironment } from '../../rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  registerSessionMirrorAttentionWaker,
  SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS
} from './session-mirror-attention-wake'

type Ref<T> = { current: T }

export type GlobalSubscriptionRefs = {
  activeRuntimeEnvironmentId: Ref<string | null>
  activeRuntimeWorktreeKey: Ref<string | null>
  visibilityResumeOmissions: Ref<Map<string, VisibilityResumeOmission>>
  snapshotReceipt: Ref<SessionTabsSnapshotHandler<void>>
  snapshotApply: Ref<SessionTabsSnapshotHandler<boolean>>
  snapshotAccepted: Ref<SessionTabsSnapshotHandler<void>>
  ownerRevisions: Ref<Map<string, number | undefined>>
}

export type GlobalSubscriptionInstallArgs = {
  runtimeSessionMirrorEnvironmentKey: string | null
  workspaceSessionReady: boolean
  refs: GlobalSubscriptionRefs
}

function parseEnvironments(value: string | null): MirroredRuntimeEnvironment[] {
  if (!value) {
    return []
  }
  return value
    .split('\u0000')
    .map((entry) => {
      const [environmentId = '', , rawGeneration = '0', rawRevision = ''] = entry.split('\u0001')
      return {
        environmentId,
        expectedEnvironmentConnectionGeneration: Number(rawGeneration),
        expectedEnvironmentPairingRevision: rawRevision === '' ? undefined : Number(rawRevision)
      }
    })
    .filter(({ environmentId }) => environmentId.trim())
}

export function installGlobalSessionTabsSubscriptions({
  runtimeSessionMirrorEnvironmentKey,
  workspaceSessionReady,
  refs
}: GlobalSubscriptionInstallArgs): WindowVisibilitySubscriptionParking | undefined {
  const environments = parseEnvironments(runtimeSessionMirrorEnvironmentKey)
  const ownerRevisions = new Map(
    (workspaceSessionReady ? environments : []).map(
      ({ environmentId, expectedEnvironmentPairingRevision }) =>
        [environmentId, expectedEnvironmentPairingRevision] as const
    )
  )
  const previousOwnerRevisions = refs.ownerRevisions.current
  for (const [environmentId, previousRevision] of previousOwnerRevisions) {
    if (
      !ownerRevisions.has(environmentId) ||
      ownerRevisions.get(environmentId) !== previousRevision
    ) {
      clearWebSessionTabsTrackingForEnvironment(environmentId)
    }
  }
  refs.ownerRevisions.current = ownerRevisions
  for (const [key, omission] of refs.visibilityResumeOmissions.current) {
    const previousRevision = previousOwnerRevisions.get(omission.environmentId)
    if (
      !ownerRevisions.has(omission.environmentId) ||
      (previousOwnerRevisions.has(omission.environmentId) &&
        ownerRevisions.get(omission.environmentId) !== previousRevision)
    ) {
      refs.visibilityResumeOmissions.current.delete(key)
    }
  }
  if (!workspaceSessionReady || environments.length === 0) {
    return undefined
  }

  const awaitingWake = new Map<string, { worktreeId?: string }>()
  const subscriptionSpecs: WindowVisibilitySubscriptionSpec[] = []
  const environmentIdBySpec: string[] = []
  const coordinator = new VisibilityResumeCoordinator({
    environments,
    environmentIdBySubscriptionSpec: environmentIdBySpec,
    omissions: refs.visibilityResumeOmissions.current,
    activeRuntimeWorktreeKey: () => refs.activeRuntimeWorktreeKey.current
  })
  refs.snapshotReceipt.current = coordinator.recordSnapshotReceipt.bind(coordinator)
  refs.snapshotApply.current = coordinator.shouldApplySnapshot.bind(coordinator)
  refs.snapshotAccepted.current = coordinator.recordSnapshot.bind(coordinator)

  for (const environment of environments) {
    const {
      environmentId,
      expectedEnvironmentConnectionGeneration,
      expectedEnvironmentPairingRevision
    } = environment
    if (
      !shouldSyncAllRuntimeSessionTabs({
        activeRuntimeEnvironmentId: environmentId,
        workspaceSessionReady
      })
    ) {
      continue
    }
    let requestedInitialLoad = false
    const expectedTrackingGeneration = getWebSessionTabsTrackingGeneration(environmentId)
    const specIndex = environmentIdBySpec.length
    environmentIdBySpec.push(environmentId)
    subscriptionSpecs.push({
      subscribe: (
        isCurrent,
        { visibilityGeneration, background, wakeHiddenSinceMs, wakeWorktreeId, wakeReplay, ended }
      ) => {
        if (background) {
          awaitingWake.set(environmentId, { worktreeId: wakeWorktreeId })
        }
        const awaitingVisibilityResumeInventory = { value: visibilityGeneration > 0 }
        // A wake's stream answers with its own inventory; the bootstrap read would count as use.
        if (!requestedInitialLoad && !background) {
          requestedInitialLoad = true
          loadInitialWebSessionTabs({
            environmentId,
            expectedEnvironmentConnectionGeneration,
            expectedEnvironmentPairingRevision,
            expectedTrackingGeneration,
            isCurrent
          })
        }
        return subscribeRuntimeEnvironment(
          {
            selector: environmentId,
            method: wakeWorktreeId ? 'session.tabs.subscribe' : 'session.tabs.subscribeAll',
            params: wakeWorktreeId ? { worktree: toRuntimeWorktreeSelector(wakeWorktreeId) } : {},
            timeoutMs: 15_000,
            expectedEnvironmentPairingRevision,
            // A wake's stream is not the user's: never use of an idle host, never a wake of one.
            ...(background ? { background: true } : {})
          },
          {
            onResponse: (response) => {
              if (
                !isCurrent() ||
                getRuntimeEnvironmentRevision(environmentId) !== expectedEnvironmentPairingRevision
              ) {
                return
              }
              // A reconnect may have missed the final notice in a different workspace.
              if (wakeWorktreeId && isRuntimeSubscriptionReplayResponse(response)) {
                dispose.wakeWhileHidden([specIndex], 'replay')
                return
              }
              const pending = awaitingWake.get(environmentId)
              const replay =
                wakeReplay?.pending &&
                response.ok &&
                typeof response.result === 'object' &&
                response.result !== null &&
                'type' in response.result &&
                response.result.type === 'snapshots'
              // Why: an end frame never reaches onClose, and an error response leaves the stream dead.
              if (!response.ok || isSessionTabsStreamEnd(response.result)) {
                ended()
              }
              handleGlobalSessionEvent({
                environmentId,
                expectedEnvironmentConnectionGeneration,
                expectedEnvironmentPairingRevision,
                expectedTrackingGeneration,
                visibilityGeneration,
                ...(background && wakeHiddenSinceMs !== undefined ? { wakeHiddenSinceMs } : {}),
                isCurrent,
                event: response.ok
                  ? response.result
                  : ({ type: 'end' } satisfies SessionTabsStreamEvent),
                response: replay ? tagRuntimeSubscriptionReplayResponse(response) : response,
                onProcessed: (worktreeId) => {
                  if (!isCurrent()) {
                    return
                  }
                  if (replay) {
                    wakeReplay.pending = false
                  }
                  // Recovery can finish after another notice has already advanced the chain.
                  if (
                    pending &&
                    pending === awaitingWake.get(environmentId) &&
                    (worktreeId === undefined || pending.worktreeId === worktreeId)
                  ) {
                    awaitingWake.delete(environmentId)
                  }
                },
                awaitingVisibilityResumeInventory,
                coordinator
              })
            },
            onError: (error) => {
              if (isCurrent()) {
                console.warn('[web-session-tabs-sync] global subscription error:', error.message)
              }
            },
            onClose: () => {
              if (isCurrent()) {
                ended()
              }
            }
          }
        )
      },
      onSubscribeError: (error) => {
        console.warn(
          '[web-session-tabs-sync] failed to subscribe globally:',
          error instanceof Error ? error.message : String(error)
        )
      },
      onUnsubscribeError: (error) => {
        console.warn('[web-session-tabs-sync] failed to unsubscribe globally:', error)
      }
    })
  }

  const dispose = installWindowVisibilitySubscriptionParking(subscriptionSpecs, {
    getVisibilityResumePriority: (index) =>
      environmentIdBySpec[index] === refs.activeRuntimeEnvironmentId.current ? 0 : 1,
    visibilityResumeStaggerMs: WEB_SESSION_TABS_VISIBILITY_RESUME_STAGGER_MS,
    onVisibilityResume: ({ visibilityGeneration, restartingSpecIndexes }) =>
      coordinator.beginVisibilityResume(visibilityGeneration, restartingSpecIndexes)
  })
  // Why: a remote agent's finish reaches this window only through these streams, so a hidden window
  // that parked them would hold the notification until it is shown again (#70636).
  const lastNotice = new Map<string, string>()
  const unregisterAttentionWaker = registerSessionMirrorAttentionWaker((environmentId, notice) => {
    const specIndexes = environmentIdBySpec.flatMap((id, index) =>
      id === environmentId ? [index] : []
    )
    if (specIndexes.length > 0) {
      const continuous =
        !awaitingWake.has(environmentId) &&
        notice?.previousNoticeId &&
        notice.previousNoticeId === lastNotice.get(environmentId)
      if (notice?.noticeId) {
        lastNotice.set(environmentId, notice.noticeId)
      } else {
        lastNotice.delete(environmentId)
      }
      const worktreeId = continuous ? notice.worktreeId : undefined
      awaitingWake.set(environmentId, { worktreeId })
      dispose.wakeWhileHidden(specIndexes, SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS, worktreeId, () =>
        awaitingWake.has(environmentId)
      )
    }
  })
  return Object.assign(
    () => {
      unregisterAttentionWaker()
      refs.snapshotReceipt.current = () => {}
      refs.snapshotApply.current = () => true
      refs.snapshotAccepted.current = () => {}
      dispose()
      for (const { environmentId, expectedEnvironmentPairingRevision } of environments) {
        const owner = { environmentId, pairingRevision: expectedEnvironmentPairingRevision }
        clearWebSessionCloseIntentsForOwner(owner)
        clearWebSessionFocusIntentsForOwner(owner)
        clearWebSessionReorderIntentsForOwner(owner)
      }
    },
    { restartEnded: dispose.restartEnded }
  )
}
