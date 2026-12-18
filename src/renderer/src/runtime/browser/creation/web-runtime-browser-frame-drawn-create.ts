// A frame-drawn server's main writes the tab under this desktop's page id before the page starts; its frame then lists the placeholder's own ids.

import { useAppStore } from '../../../store/index'
import { pendingEmptyGroupCreation } from '../../workspace-layout/commands/empty-group-layout-owner'
import { afterLayoutFrame } from '../../workspace-layout/frames/layout-frame-position'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import {
  discardStagedWebRuntimeBrowserTab,
  resolveStagedWebRuntimeBrowserTabGroupId
} from './web-runtime-browser-tab-staging'
import { serverTabIdOf } from '../../workspace-layout/server/server-layout-frame-ids'
import {
  resolveWebRuntimeBrowserClientTargetGroupId,
  type CreateWebRuntimeSessionBrowserTabArgs,
  type WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'
import type { BrowserTabCreateResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'

export type FrameDrawnTargetGroupState = {
  pending: Promise<boolean> | null
  createdOnServer: boolean
}

/** Captures an in-flight or already-applied `createEmptyGroup` for a caller-created split target. */
export function captureFrameDrawnTargetGroup(
  frameDrawn: boolean,
  environmentId: string,
  args: Pick<
    CreateWebRuntimeSessionBrowserTabArgs,
    'worktreeId' | 'clientTargetGroupId' | 'clientTargetGroupCreated'
  >
): FrameDrawnTargetGroupState {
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
  context: WebRuntimeBrowserCreationContext
): Promise<void> {
  if (context.frameDrawnTargetGroup.pending) {
    context.frameDrawnTargetGroup.createdOnServer = await context.frameDrawnTargetGroup.pending
  }
}

/** A frame-drawn tab goes where its placeholder is: the server's group and order are this desktop's. */
export function frameDrawnCreatePlace(context: WebRuntimeBrowserCreationContext): {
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
    Boolean(groupId) && (!isClientCreatedGroup || context.frameDrawnTargetGroup.createdOnServer)
  return {
    // A group only this desktop made is unknown to the server, which then uses its active group.
    ...(canTargetGroup ? { targetGroupId: groupId } : {}),
    ...(args.clientAfterTabId ? { afterTabId: serverTabIdOf(args.clientAfterTabId) } : {})
  }
}

/** Waits for the frame that shows the created tab, then lets frames draw the placeholder as that tab. */
export async function settleFrameDrawnBrowserCreate(
  context: WebRuntimeBrowserCreationContext,
  created: BrowserTabCreateResult,
  /** A client-hosted page's handle comes with its placement from session.tabs, as before. */
  clientHosted: boolean
): Promise<void> {
  await waitForLayoutFrame(created.frameSeq, context.environmentId)
  const staged = context.staged
  if (!staged) {
    return
  }
  const state = useAppStore.getState()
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
}

export function waitForLayoutFrame(frameSeq: number | undefined, environmentId: string) {
  return new Promise<void>((resolve) => afterLayoutFrame(frameSeq, resolve, environmentId))
}
