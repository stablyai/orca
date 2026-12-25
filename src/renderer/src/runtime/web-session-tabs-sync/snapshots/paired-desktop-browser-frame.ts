import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { browserPagesOnlySessionTabs } from '../../../../../shared/remote-runtime/session-graph/session-tabs-without'
import { useAppStore } from '@/store/index'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import { isFrameDrawnServerWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import { otherRuntimeOwningWorktree } from '../identity/session-tabs-frame-owner'
import type { WebSessionTabsSnapshotApplyOptions } from '../state'
import { carryBrowserInitializationReceipt } from '../tab-projection/browser-initialization-presentation'

export type ScopedSessionTabsFrame = {
  snapshot: RuntimeMobileSessionTabsResult
  options: WebSessionTabsSnapshotApplyOptions | undefined
  /** A paired desktop's frame for a workspace another server owns. */
  isPairedDesktopFrame: boolean
}

/** A paired desktop speaks only for the pages it runs in another server's workspace (#77165): the
 *  owner has its terminals, chats and layout. */
export function scopeSessionTabsFrame(
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  options: WebSessionTabsSnapshotApplyOptions | undefined
): ScopedSessionTabsFrame {
  const server =
    options?.contentScope === 'agent-session'
      ? null
      : otherRuntimeOwningWorktree(useAppStore.getState(), environmentId, snapshot.worktree)
  if (!server) {
    return { snapshot, options, isPairedDesktopFrame: false }
  }
  // Released desktops list the server's own tabs too, without naming the server.
  const serverTabIds = new Set(
    serverLayoutApplyRoute(server, snapshot.worktree)
      ?.serverLayout?.()
      ?.browserTabs.flatMap((tab) => (tab.clientHost?.desktopOnly ? [] : [tab.id]))
  )
  const pages = browserPagesOnlySessionTabs(
    snapshot,
    (tab) => tab.placement?.kind !== 'client' && !serverTabIds.has(tab.browserWorkspaceId)
  )
  carryBrowserInitializationReceipt(snapshot, pages)
  return {
    snapshot: pages,
    options: {
      ...options,
      contentScope: 'browser',
      keepsServerGroups: isFrameDrawnServerWorkspace(server, snapshot.worktree)
    },
    isPairedDesktopFrame: true
  }
}
