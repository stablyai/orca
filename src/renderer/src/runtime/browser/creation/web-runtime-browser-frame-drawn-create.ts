// A frame-drawn server's main writes the tab under this desktop's page id before the page starts; its frame then lists the placeholder's own ids.

import { useAppStore } from '../../../store/index'
import { afterLayoutFrame } from '../../workspace-layout/frames/layout-frame-position'
import { discardStagedWebRuntimeBrowserTab } from './web-runtime-browser-tab-staging'
import { serverTabIdOf } from '../../workspace-layout/server/server-layout-frame-ids'
import {
  resolveWebRuntimeBrowserClientTargetGroupId,
  type WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { BrowserTabCreateResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'

/** A frame-drawn tab goes where its placeholder is: the server's group and order are this desktop's. */
export function frameDrawnCreatePlace(context: WebRuntimeBrowserCreationContext): {
  targetGroupId?: string
  afterTabId?: string
} {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return {}
  }
  const { args } = context
  if (!context.frameDrawn) {
    return {}
  }
  const groupId = resolveWebRuntimeBrowserClientTargetGroupId(args)
  return {
    // A group only this desktop made is unknown to the server, which then uses its active group.
    ...(groupId && !args.clientTargetGroupCreated ? { targetGroupId: groupId } : {}),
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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => afterLayoutFrame(frameSeq, resolve, environmentId))
}
