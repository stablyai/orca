import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '../../../store/index'
import type { AppState } from '@/store/types'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resolveSessionTabsFrameOwnerConflict } from '../../web-session-tabs-sync/identity/session-tabs-frame-owner'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { afterLayoutFrame } from '../../workspace-layout/frames/layout-frame-position'
import {
  browserCreateFailureCode,
  DEFINITIVE_BROWSER_CREATE_FAILURE_CODES
} from './web-runtime-browser-create-failure-code'
import { readBrowserTabCloseResult } from './web-runtime-browser-create-replies'
import { hasMaterializedWebRuntimeBrowserPage } from './web-runtime-browser-materialization'
import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { clearWebSessionFocusIntentIfMatches } from '../../web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  sendEmptyGroupClosed,
  sendEmptyGroupClosedToOwner
} from '../../workspace-layout/commands/empty-group-layout-owner'
import {
  claimWebSessionBrowserPlacementGroupCleanup,
  forgetWebSessionBrowserPlacement,
  isWebSessionBrowserPlacementGroupReserved,
  releaseWebSessionBrowserPlacementGroup
} from '../placement/web-session-browser-placement'
import {
  discardStagedWebRuntimeBrowserTab,
  reconcileClosedRemoteBrowserPageLocally,
  StagedWebRuntimeBrowserTabCancelledError
} from './web-runtime-browser-tab-staging'
import type {
  WebRuntimeBrowserCreationContext,
  WebRuntimeBrowserCreationFailureInfo
} from './web-runtime-browser-creation-context'
import type { FrameDrawnTargetGroupState } from './web-runtime-browser-frame-drawn-create'

function isDefinitiveBrowserCreateFailure(error: unknown): boolean {
  return DEFINITIVE_BROWSER_CREATE_FAILURE_CODES.some((code) => hasRuntimeRpcErrorCode(error, code))
}

type WebRuntimeBrowserCreationFailure = {
  cleanupPageId: string | null
  createOutcomeUnknown: boolean
  ownsClientGroupCleanup: boolean
  recoveryError: unknown
}

export function prepareWebRuntimeBrowserCreationFailure(
  context: WebRuntimeBrowserCreationContext,
  error: unknown
): WebRuntimeBrowserCreationFailure {
  const { args, environmentId, guardedPageId } = context
  context.unsubscribeFocusGuard()
  // Unwind optimistic rows before cleanup RPCs so failure leaves no dead tab during browser.tabClose.
  if (context.staged) {
    discardStagedWebRuntimeBrowserTab(context.staged)
  }
  const createFailureDefinitive = isDefinitiveBrowserCreateFailure(error)
  const cleanupPageId =
    context.createdPageId ??
    (context.createAttempted && !createFailureDefinitive && context.hostSupportsKnownPageId
      ? context.provisionalPageId
      : null)
  const createOutcomeUnknown = !cleanupPageId && !createFailureDefinitive
  const ownsClientGroupCleanup = args.clientTargetGroupId
    ? releaseWebSessionBrowserPlacementGroup({
        environmentId,
        worktreeId: args.worktreeId,
        remotePageId: guardedPageId,
        groupId: args.clientTargetGroupId,
        callerCreatedGroup: args.clientTargetGroupCreated === true
      })
    : false
  if (!args.clientTargetGroupId) {
    forgetWebSessionBrowserPlacement({
      environmentId,
      worktreeId: args.worktreeId,
      remotePageId: guardedPageId
    })
  }
  return { cleanupPageId, createOutcomeUnknown, ownsClientGroupCleanup, recoveryError: null }
}

function shouldCompensateAcknowledgedServerGroup(
  state: AppState,
  ownerEnvironmentId: string,
  worktreeId: string,
  groupId: string
): boolean {
  const groupStillPresentLocally = (state.groupsByWorktree[worktreeId] ?? []).some(
    (group) => group.id === groupId
  )
  // If the same owner still owns the workspace and local cleanup kept the group because it owns a tab, keep it on that owner.
  return !(
    groupStillPresentLocally &&
    runtimeEnvironmentIdUnlessTwin(state, worktreeId) === ownerEnvironmentId
  )
}

function compensateFailedClientTargetGroup(
  context: Pick<WebRuntimeBrowserCreationContext, 'frameDrawn'>,
  worktreeId: string,
  groupId: string,
  targetGroup?: FrameDrawnTargetGroupState
): void {
  if (!targetGroup) {
    useAppStore.getState().closeEmptyGroup(worktreeId, groupId)
    return
  }
  if (targetGroup.acknowledgedEnvironmentId) {
    const ownerEnvironmentId = targetGroup.acknowledgedEnvironmentId
    useAppStore.getState().closeEmptyGroup(worktreeId, groupId, { localOnly: true })
    const state = useAppStore.getState()
    if (shouldCompensateAcknowledgedServerGroup(state, ownerEnvironmentId, worktreeId, groupId)) {
      sendEmptyGroupClosedToOwner(state, ownerEnvironmentId, worktreeId, groupId)
    }
    return
  }
  if (targetGroup.pending && targetGroup.outcome === null) {
    useAppStore.getState().closeEmptyGroup(worktreeId, groupId, { localOnly: true })
    void targetGroup.pending.then((outcome) => {
      if (!outcome.created || isWebSessionBrowserPlacementGroupReserved({ worktreeId, groupId })) {
        return
      }
      const state = useAppStore.getState()
      if (outcome.ownerEnvironmentId) {
        if (
          shouldCompensateAcknowledgedServerGroup(
            state,
            outcome.ownerEnvironmentId,
            worktreeId,
            groupId
          )
        ) {
          sendEmptyGroupClosedToOwner(state, outcome.ownerEnvironmentId, worktreeId, groupId)
        }
        return
      }
      const ownsTab = (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
        (tab) => tab.groupId === groupId
      )
      if (!ownsTab) {
        sendEmptyGroupClosed(state, worktreeId, groupId)
      }
    })
    return
  }
  if (targetGroup.outcome?.created === false || context.frameDrawn) {
    useAppStore.getState().closeEmptyGroup(worktreeId, groupId, { localOnly: true })
    return
  }
  useAppStore.getState().closeEmptyGroup(worktreeId, groupId)
}

export function finishWebRuntimeBrowserCreationFailure(
  context: WebRuntimeBrowserCreationContext,
  failure: WebRuntimeBrowserCreationFailure,
  error: unknown,
  targetGroup?: FrameDrawnTargetGroupState
): false {
  const { args, intentOwner, guardedPageId } = context
  if (context.shouldFocusOnCreate) {
    clearWebSessionFocusIntentIfMatches(intentOwner, args.worktreeId, guardedPageId)
  }
  if (
    args.clientTargetGroupId &&
    claimWebSessionBrowserPlacementGroupCleanup({
      worktreeId: args.worktreeId,
      groupId: args.clientTargetGroupId,
      ownsGroupCleanup: failure.ownsClientGroupCleanup
    })
  ) {
    compensateFailedClientTargetGroup(
      context,
      args.worktreeId,
      args.clientTargetGroupId,
      targetGroup
    )
  }
  const cancelled = error instanceof StagedWebRuntimeBrowserTabCancelledError
  // Why: without stage and code a failed link open left only a generic toast (P0 "Unable to open URL").
  const info: WebRuntimeBrowserCreationFailureInfo = {
    stage: context.createdPageId ? 'materialize' : context.createAttempted ? 'create' : 'prepare',
    code: cancelled ? 'closed_before_open' : browserCreateFailureCode(error)
  }
  args.onFailure?.(info)
  if (cancelled) {
    console.warn('[web-runtime-session] browser tab was closed before its create finished')
  } else if (args.failureLogMode === 'operation-only') {
    console.warn(
      `[web-runtime-session] failed to open browser tab at ${info.stage} (${info.code ?? 'no code'})`
    )
    recordRendererCrashBreadcrumb('web_runtime_browser_create_failed', info)
  } else {
    console.warn('[web-runtime-session] failed to create browser tab:', errorMessage(error))
  }
  if (failure.recoveryError) {
    throw new Error('The paired runtime could not recover the failed browser creation.', {
      cause: failure.recoveryError
    })
  }
  if (!context.createAttempted) {
    throw error
  }
  if (failure.createOutcomeUnknown) {
    throw new Error('The paired runtime did not confirm whether the browser tab was created.', {
      cause: error
    })
  }
  return false
}

export async function closeUnreconciledBrowserTab(
  context: WebRuntimeBrowserCreationContext,
  cleanupPageId: string
): Promise<void> {
  const { environmentId, args } = context
  const closeResult = readBrowserTabCloseResult(
    await context.callEnvironment({
      method: 'browser.tabClose',
      params: {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        page: cleanupPageId
      },
      timeoutMs: 15_000
    })
  )
  if (!closeResult.closed) {
    throw new Error('The paired runtime did not close the unreconciled browser tab.')
  }
  if (
    (context.frameDrawn || context.releaseDrawn) &&
    isFrameDrawnServerWorkspace(environmentId, args.worktreeId)
  ) {
    // The hold ends after the frame without the tab, so the closed placeholder never redraws.
    await new Promise<void>((resolve) =>
      afterLayoutFrame(closeResult.frameSeq, resolve, environmentId)
    )
  }
  if (
    resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), environmentId, args.worktreeId) ===
    null
  ) {
    await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId, {
      expectedEnvironmentPairingRevision: context.intentOwner.pairingRevision,
      afterCurrentInFlight: true,
      errorMode: 'throw'
    })
  } else {
    reconcileClosedRemoteBrowserPageLocally(environmentId, args.worktreeId, cleanupPageId)
  }
  if (
    hasMaterializedWebRuntimeBrowserPage(
      useAppStore.getState(),
      environmentId,
      args.worktreeId,
      cleanupPageId
    )
  ) {
    throw new Error('The closed browser tab remained materialized in the client.')
  }
}
