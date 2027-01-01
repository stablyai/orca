// A frame-drawn server's main writes the tab under this desktop's page id before the page starts; its frame then lists the placeholder's own ids.

import { subscribeLinkOpenRequests } from '../../../lib/links/link-open-request'
import { useAppStore } from '../../../store/index'
import { subscribeAppStoreKeys } from '../../../store/use-app-store-keys'
import { pendingEmptyGroupCreation } from '../../workspace-layout/commands/empty-group-layout-owner'
import { afterLayoutFrame } from '../../workspace-layout/frames/layout-frame-position'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { awaitsServerFrames } from '../../workspace-layout/server/awaited-server-frames'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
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

/** Waits for the frame that shows the created tab, then lets frames draw the placeholder as that tab.
 *  False when the workspace stays on the mirror, which then adopts the placeholder. */
export async function settleFrameDrawnBrowserCreate(
  context: WebRuntimeBrowserCreationContext,
  created: BrowserTabCreateResult,
  /** A client-hosted page's handle comes with its placement from session.tabs, as before. */
  clientHosted: boolean
): Promise<boolean> {
  const { environmentId, staged } = context
  const { worktreeId } = context.args
  await waitForLayoutFrame(created.frameSeq, environmentId)
  const state = useAppStore.getState()
  if (
    !isFrameDrawnServerWorkspace(environmentId, worktreeId) &&
    !awaitsServerFrames(state, environmentId, worktreeId)
  ) {
    return false
  }
  if (!staged) {
    return true
  }
  if (created.browserPageId !== staged.pageId) {
    // A host that minted its own id: its frame draws that tab, so the placeholder goes.
    discardStagedWebRuntimeBrowserTab(staged)
  } else if (
    !clientHosted &&
    state.remoteBrowserPageHandlesByPageId[staged.pageId]?.staged === true
  ) {
    state.setRemoteBrowserPageHandle(staged.pageId, {
      environmentId: context.environmentId,
      remotePageId: created.browserPageId
    })
  }
  staged.releaseDrawn?.()
  return true
}

export function waitForLayoutFrame(frameSeq: number | undefined, environmentId: string) {
  return new Promise<void>((resolve) => afterLayoutFrame(frameSeq, resolve, environmentId))
}
