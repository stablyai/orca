// A frame-drawn server's main writes the tab under this desktop's page id before the page starts; its frame then lists the placeholder's own ids.

import { assertPairedRuntimeBrowserFrameOwnerAvailable } from '../../../lib/workspace/creation/surface-policy/client-creation-action-policy'
import { subscribeLinkOpenRequests } from '../../../lib/links/link-open-request'
import { useAppStore } from '../../../store/index'
import { subscribeAppStoreKeys } from '../../../store/use-app-store-keys'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resolveSessionTabsFrameOwnerConflict } from '../../web-session-tabs-sync/identity/session-tabs-frame-owner'
import {
  acknowledgedEmptyGroupOwner,
  pendingEmptyGroupCreation,
  type EmptyGroupCreationOutcome
} from '../../workspace-layout/commands/empty-group-layout-owner'
import { afterLayoutFrame } from '../../workspace-layout/frames/layout-frame-position'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import { hasMaterializedWebRuntimeBrowserPage } from './web-runtime-browser-materialization'
import {
  discardStagedWebRuntimeBrowserTab,
  isStagedWebRuntimeBrowserTabLive,
  resolveStagedWebRuntimeBrowserTabGroupId,
  StagedWebRuntimeBrowserTabCancelledError
} from './web-runtime-browser-tab-staging'
import { assertCurrentNavigationRequest } from './web-runtime-browser-created-tab-goto'
import { serverTabIdOf } from '../../workspace-layout/server/server-layout-frame-ids'
import {
  resolveWebRuntimeBrowserClientTargetGroupId,
  type WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'
import type { BrowserTabCreateResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

export type FrameDrawnTargetGroupState = {
  pending: Promise<EmptyGroupCreationOutcome> | null
  createdOnServer: boolean
  /** Exact paired runtime that acknowledged `createEmptyGroup`, if known. */
  acknowledgedEnvironmentId: string | null
  outcome: EmptyGroupCreationOutcome | null
}

function applyEmptyGroupOutcome(
  targetGroup: FrameDrawnTargetGroupState,
  outcome: EmptyGroupCreationOutcome,
  frameDrawn: boolean,
  environmentId: string
): void {
  targetGroup.outcome = outcome
  targetGroup.acknowledgedEnvironmentId = outcome.created ? outcome.ownerEnvironmentId : null
  targetGroup.createdOnServer =
    frameDrawn && outcome.created && outcome.ownerEnvironmentId === environmentId
}

/** Captures an in-flight or already-applied `createEmptyGroup` for a caller-created split target. */
export function captureFrameDrawnTargetGroup(
  context: Pick<WebRuntimeBrowserCreationContext, 'frameDrawn' | 'environmentId' | 'args'>
): FrameDrawnTargetGroupState {
  const { frameDrawn, environmentId, args } = context
  if (!args.clientTargetGroupCreated || !args.clientTargetGroupId) {
    return { pending: null, createdOnServer: false, acknowledgedEnvironmentId: null, outcome: null }
  }
  const pending = pendingEmptyGroupCreation(args.worktreeId, args.clientTargetGroupId)
  if (pending) {
    const targetGroup: FrameDrawnTargetGroupState = {
      pending,
      createdOnServer: false,
      acknowledgedEnvironmentId: null,
      outcome: null
    }
    void pending.then((outcome) => {
      applyEmptyGroupOutcome(targetGroup, outcome, frameDrawn, environmentId)
    })
    return targetGroup
  }
  const acknowledgedOwner = acknowledgedEmptyGroupOwner(args.worktreeId, args.clientTargetGroupId)
  if (acknowledgedOwner) {
    return {
      pending: null,
      createdOnServer: frameDrawn && acknowledgedOwner === environmentId,
      acknowledgedEnvironmentId: acknowledgedOwner,
      outcome: { created: true, ownerEnvironmentId: acknowledgedOwner }
    }
  }
  const createdOnServer =
    frameDrawn &&
    serverLayoutApplyRoute(environmentId, args.worktreeId)
      ?.serverLayout?.()
      ?.groups.some((group) => group.id === args.clientTargetGroupId) === true
  return {
    pending: null,
    createdOnServer,
    acknowledgedEnvironmentId: createdOnServer ? environmentId : null,
    outcome: createdOnServer ? { created: true, ownerEnvironmentId: environmentId } : null
  }
}

export async function awaitFrameDrawnTargetGroup(
  context: WebRuntimeBrowserCreationContext,
  targetGroup: FrameDrawnTargetGroupState
): Promise<void> {
  const isStagedClosed = (): boolean =>
    context.staged !== null &&
    !isStagedWebRuntimeBrowserTabLive(context.staged, context.args.worktreeId)
  const checkActive = (): void => {
    assertCurrentNavigationRequest(context.args)
    if (isStagedClosed()) {
      throw new StagedWebRuntimeBrowserTabCancelledError()
    }
  }
  checkActive()
  const pending = context.frameDrawn ? targetGroup.pending : null
  if (!pending) {
    return
  }
  const isCancelled = (): boolean =>
    context.args.isCurrentRequest?.() === false ||
    context.args.initialNavigationSignal?.aborted === true ||
    isStagedClosed()
  await new Promise<void>((resolve) => {
    let settled = false
    const signal = context.args.initialNavigationSignal
    const done = (): void => {
      if (settled) {
        return
      }
      settled = true
      unsubscribeRequests()
      unsubscribeStore()
      signal?.removeEventListener('abort', onCancel)
      resolve()
    }
    const onCancel = (): void => {
      if (isCancelled()) {
        done()
      }
    }
    const unsubscribeRequests = context.args.isCurrentRequest
      ? subscribeLinkOpenRequests(onCancel)
      : () => {}
    const unsubscribeStore = context.staged
      ? subscribeAppStoreKeys(['browserTabsByWorktree'], onCancel)
      : () => {}
    signal?.addEventListener('abort', onCancel, { once: true })
    if (isCancelled()) {
      done()
      return
    }
    void pending.then(
      (outcome) => {
        applyEmptyGroupOutcome(targetGroup, outcome, context.frameDrawn, context.environmentId)
        done()
      },
      () => done()
    )
  })
  checkActive()
}

/** A frame-drawn tab goes where its placeholder is: the server's group and order are this desktop's. */
export function frameDrawnCreatePlace(
  context: WebRuntimeBrowserCreationContext,
  targetGroup?: FrameDrawnTargetGroupState
): {
  targetGroupId?: string
  afterTabId?: string
} {
  const { args } = context
  if (!context.frameDrawn) {
    return {}
  }
  const groupId =
    (context.staged
      ? resolveStagedWebRuntimeBrowserTabGroupId(context.staged, args.worktreeId)
      : undefined) ?? resolveWebRuntimeBrowserClientTargetGroupId(args)
  const isClientCreatedGroup =
    args.clientTargetGroupCreated === true && groupId === args.clientTargetGroupId
  const canTargetGroup =
    Boolean(groupId) && (!isClientCreatedGroup || targetGroup?.createdOnServer === true)
  return {
    // A group only this desktop made is unknown to the server, which then uses its active group.
    ...(canTargetGroup ? { targetGroupId: groupId } : {}),
    ...(args.clientAfterTabId ? { afterTabId: serverTabIdOf(args.clientAfterTabId) } : {})
  }
}

function serverLayoutAdoptsBrowserPage(
  layout: PublishedWorkspaceLayout | undefined,
  browserPageId: string
): boolean {
  if (!layout) {
    return false
  }
  const matchingBrowserTabIds = new Set(
    layout.browserTabs
      .filter(
        (browserTab) =>
          browserTab.id === browserPageId || browserTab.pageIds?.includes(browserPageId) === true
      )
      .map((browserTab) => browserTab.id)
  )
  return (
    matchingBrowserTabIds.size > 0 &&
    layout.tabs.some((tab) => tab.kind === 'browser' && matchingBrowserTabIds.has(tab.entityId))
  )
}

/** Waits for the frame that adopts the created tab for this runtime/workspace, then settles staging. */
export async function settleFrameDrawnBrowserCreate(
  context: WebRuntimeBrowserCreationContext,
  created: BrowserTabCreateResult,
  /** A client-hosted page's handle comes with its placement from session.tabs, as before. */
  clientHosted: boolean
): Promise<boolean> {
  await waitForLayoutFrame(created.frameSeq, context.environmentId)
  const staged = context.staged
  const { environmentId } = context
  const { worktreeId } = context.args
  // Releasing the hold redraws the tab from the frame, which would hide a close made during the wait.
  if (staged && !isStagedWebRuntimeBrowserTabLive(staged, worktreeId)) {
    throw new StagedWebRuntimeBrowserTabCancelledError()
  }
  const state = useAppStore.getState()
  const releaseStaged = (): void => {
    staged?.releaseDrawn?.()
  }
  if (resolveSessionTabsFrameOwnerConflict(state, environmentId, worktreeId) !== null) {
    releaseStaged()
    assertPairedRuntimeBrowserFrameOwnerAvailable(state, environmentId, worktreeId)
  }
  const route = isFrameDrawnServerWorkspace(environmentId, worktreeId)
    ? serverLayoutApplyRoute(environmentId, worktreeId)
    : null
  if (!route) {
    releaseStaged()
    return false
  }
  if (!serverLayoutAdoptsBrowserPage(route.serverLayout?.(), created.browserPageId)) {
    releaseStaged()
    if (!clientHosted) {
      throw new Error('The created browser tab did not materialize in the client.')
    }
    return false
  }
  if (staged) {
    if (created.browserPageId !== staged.pageId) {
      // A host that minted its own id: its frame draws that tab, so the placeholder goes.
      discardStagedWebRuntimeBrowserTab(staged)
      context.staged = null
    } else if (
      !clientHosted &&
      state.remoteBrowserPageHandlesByPageId[staged.pageId]?.staged === true
    ) {
      state.setRemoteBrowserPageHandle(staged.pageId, {
        environmentId,
        remotePageId: created.browserPageId
      })
    }
    releaseStaged()
  }
  if (clientHosted) {
    return false
  }
  if (
    !hasMaterializedWebRuntimeBrowserPage(
      useAppStore.getState(),
      environmentId,
      worktreeId,
      created.browserPageId
    )
  ) {
    throw new Error('The created browser tab did not materialize in the client.')
  }
  return true
}

export function waitForLayoutFrame(frameSeq: number | undefined, environmentId: string) {
  return new Promise<void>((resolve) => afterLayoutFrame(frameSeq, resolve, environmentId))
}
