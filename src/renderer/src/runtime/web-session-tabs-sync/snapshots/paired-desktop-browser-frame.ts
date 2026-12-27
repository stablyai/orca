import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { hostSnapshotAffirmsWorktreeContents } from '../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { browserPagesOnlySessionTabs } from '../../../../../shared/remote-runtime/session-graph/session-tabs-without'
import { useAppStore } from '@/store/index'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import { isFrameDrawnServerWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import {
  drawnPairedDesktopPageIds,
  listsOwnCopy,
  otherRuntimeOwningWorktree
} from '../identity/session-tabs-frame-owner'
import {
  latestSessionTabsSnapshotByWorktree,
  sessionTabsFreshnessKey,
  type WebSessionTabsSnapshotApplyOptions
} from '../state'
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
  const state = useAppStore.getState()
  const server =
    options?.contentScope === 'agent-session'
      ? null
      : otherRuntimeOwningWorktree(state, environmentId, snapshot.worktree)
  if (!server) {
    return {
      snapshot,
      options: hostSnapshotAffirmsWorktreeContents(snapshot)
        ? options
        : { ...options, awaitsServerLayout: true },
      isPairedDesktopFrame: false
    }
  }
  const route = serverLayoutApplyRoute(server, snapshot.worktree)
  const keepsServerGroups = isFrameDrawnServerWorkspace(server, snapshot.worktree)
  const latest = latestSessionTabsSnapshotByWorktree.get(
    sessionTabsFreshnessKey(server, snapshot.worktree)
  )
  const serverAnswered = keepsServerGroups
    ? route !== null
    : latest !== undefined && hostSnapshotAffirmsWorktreeContents(latest)
  // Released desktops list the server's own tabs too, without naming the server.
  const serverTabIds = new Set(
    route
      ?.serverLayout?.()
      ?.browserTabs.flatMap((tab) => (tab.clientHost?.desktopOnly ? [] : [tab.id]))
  )
  // A desktop with its own copy adds no page here, only updates or closes what it already drew.
  const drawnPageIds = listsOwnCopy(state, environmentId, snapshot.worktree)
    ? drawnPairedDesktopPageIds(state, environmentId, snapshot.worktree)
    : null
  const pages = browserPagesOnlySessionTabs(
    snapshot,
    (tab) =>
      tab.placement?.kind !== 'client' &&
      !serverTabIds.has(tab.browserWorkspaceId) &&
      (!drawnPageIds || (tab.browserPageId !== null && drawnPageIds.has(tab.browserPageId)))
  )
  carryBrowserInitializationReceipt(snapshot, pages)
  return {
    snapshot: pages,
    options: {
      ...options,
      contentScope: 'browser',
      keepsServerGroups,
      awaitsServerLayout: !serverAnswered
    },
    isPairedDesktopFrame: true
  }
}
