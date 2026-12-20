// A frame-drawn server's main writes the tab under this desktop's page id before the page starts; its frame then lists the placeholder's own ids.

import { assertPairedRuntimeBrowserFrameOwnerAvailable } from '../../../lib/workspace/creation/surface-policy/client-creation-action-policy'
import { subscribeLinkOpenRequests } from '../../../lib/links/link-open-request'
import { useAppStore } from '../../../store/index'
import { subscribeAppStoreKeys } from '../../../store/use-app-store-keys'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resolveSessionTabsFrameOwnerConflict } from '../../web-session-tabs-sync/identity/session-tabs-frame-owner'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { pendingEmptyGroupCreation } from '../../workspace-layout/commands/empty-group-layout-owner'
import { afterLayoutFrame } from '../../workspace-layout/frames/layout-frame-position'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import { readBrowserTabCloseResult } from './web-runtime-browser-create-replies'
import { hasMaterializedWebRuntimeBrowserPage } from './web-runtime-browser-materialization'
import {
  discardStagedWebRuntimeBrowserTab,
  isStagedWebRuntimeBrowserTabLive,
  reconcileClosedRemoteBrowserPageLocally,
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
  pending: Promise<boolean> | null
  createdOnServer: boolean
}

/** Captures an in-flight or already-applied `createEmptyGroup` for a caller-created split target. */
export function captureFrameDrawnTargetGroup(
  context: Pick<WebRuntimeBrowserCreationContext, 'frameDrawn' | 'environmentId' | 'args'>
): FrameDrawnTargetGroupState {
  const { frameDrawn, environmentId, args } = context
  if (!frameDrawn || !args.clientTargetGroupCreated || !args.clientTargetGroupId) {
    return { pending: null, createdOnServer: false }
  }
  const pending = pendingEmptyGroupCreation(args.worktreeId, args.clientTargetGroupId)
  const createdOnServer =
    pending === null &&
    serverLayoutApplyRoute(environmentId, args.worktreeId)
      ?.serverLayout?.()
      ?.groups.some((group) => group.id === args.clientTargetGroupId) === true
  return { pending, createdOnServer }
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
  const pending = targetGroup.pending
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
      (created) => {
        targetGroup.createdOnServer = created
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

export function shouldWaitForFrameDrawnClose(
  context: Pick<WebRuntimeBrowserCreationContext, 'frameDrawn' | 'environmentId' | 'args'>
): boolean {
  return (
    context.frameDrawn &&
    isFrameDrawnServerWorkspace(context.environmentId, context.args.worktreeId)
  )
}

export function canRefreshOwnerSessionTabsOnCleanup(
  environmentId: string,
  worktreeId: string
): boolean {
  return (
    resolveSessionTabsFrameOwnerConflict(useAppStore.getState(), environmentId, worktreeId) === null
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
  const state = useAppStore.getState()
  const { environmentId } = context
  const { worktreeId } = context.args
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
  const stagedLive = staged !== null && isStagedWebRuntimeBrowserTabLive(staged, worktreeId)
  if (staged) {
    if (created.browserPageId !== staged.pageId) {
      // A host that minted its own id: its frame draws that tab, so the placeholder goes.
      discardStagedWebRuntimeBrowserTab(staged)
      if (stagedLive) {
        context.staged = null
      }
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
  if (staged && !stagedLive) {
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
  if (shouldWaitForFrameDrawnClose(context)) {
    // The hold ends after the frame without the tab, so the closed placeholder never redraws.
    await waitForLayoutFrame(closeResult.frameSeq, environmentId)
  }
  if (canRefreshOwnerSessionTabsOnCleanup(environmentId, args.worktreeId)) {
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
