// A frame-drawn server's main writes the tab under this desktop's page id before the page starts; its frame then lists the placeholder's own ids.

import { useAppStore } from '../../../store/index'
import { afterLayoutFrame } from '../../workspace-layout/frames/layout-frame-position'
import { discardStagedWebRuntimeBrowserTab } from './web-runtime-browser-tab-staging'
import { serverTabIdOf } from '../../workspace-layout/server/server-layout-frame-ids'
import {
  resolveWebRuntimeBrowserClientTargetGroupId,
  type WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'
import type { BrowserTabCreateResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import type { NewGroupSplit } from '../../../../../shared/workspace-layout/workspace-layout-command-types'

/** A frame-drawn tab goes where its placeholder is: the server's group and order are this desktop's. */
export function frameDrawnCreatePlace(context: WebRuntimeBrowserCreationContext): {
  targetGroupId?: string
  groupSplit?: NewGroupSplit
  afterTabId?: string
} {
  const { args } = context
  if (!context.frameDrawn) {
    return {}
  }
  const afterTab = args.clientAfterTabId ? { afterTabId: serverTabIdOf(args.clientAfterTabId) } : {}
  if (args.split) {
    const splitGroupId = context.staged?.groupId ?? context.stagedGroupId
    if (!splitGroupId) {
      return afterTab
    }
    return {
      targetGroupId: splitGroupId,
      groupSplit: {
        besideGroupId: args.split.sourceGroupId,
        ...(args.split.besideLastGroupId
          ? { besideLastGroupId: args.split.besideLastGroupId }
          : {}),
        direction: args.split.splitDirection
      },
      ...afterTab
    }
  }
  const groupId = resolveWebRuntimeBrowserClientTargetGroupId(args)
  return {
    ...(groupId ? { targetGroupId: groupId } : {}),
    ...afterTab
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
