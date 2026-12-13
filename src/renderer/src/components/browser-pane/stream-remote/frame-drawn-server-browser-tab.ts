import { useAppStore } from '@/store/index'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'

/** A frame-drawn server tab a page shows in; `clientHosted` when a desktop hosts that page for the server. */
export type FrameDrawnServerTab = { id: string; clientHosted: boolean }

/** The tab showing this page when that server's frames draw its workspace, so the page joins it there. */
export function frameDrawnServerTabOfPage(
  environmentId: string,
  pageId: string
): FrameDrawnServerTab | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const state = useAppStore.getState()
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.browserTabsByWorktree)) {
    const tab = tabs.find((entry) =>
      state.browserPagesByWorkspace[entry.id]?.some((page) => page.id === pageId)
    )
    if (tab) {
      return isFrameDrawnServerWorkspace(environmentId, worktreeId)
        ? { id: tab.id, clientHosted: !!tab.clientHost && tab.clientHost.desktopOnly !== true }
        : null
    }
  }
  return null
}

/** Switch point: a new page of a frame-drawn server tab joins that tab under its own id, so the next frame does not draw it as a second tab. */
export function joinFrameDrawnServerTab(
  lookup: ((environmentId: string, pageId: string) => FrameDrawnServerTab | null) | undefined,
  token: { environmentId: string; tabId: string }
): { browserTabId?: string; page?: string } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return {}
  }
  const tab = token.tabId ? lookup?.(token.environmentId, token.tabId) : null
  return tab ? { browserTabId: tab.id, page: token.tabId } : {}
}
