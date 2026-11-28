import { useAppStore } from '@/store/index'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'

/** A frame-drawn server tab a page shows in; `clientHosted` when a desktop hosts that page for the server. */
export type FrameDrawnServerTab = { id: string; clientHosted: boolean }

/** The tab showing this page when that server's frames draw its workspace, so the page joins it there. */
export function frameDrawnServerTabOfPage(
  environmentId: string,
  pageId: string
): FrameDrawnServerTab | null {
  const state = useAppStore.getState()
  for (const [worktreeId, tabs] of Object.entries(state.browserTabsByWorktree)) {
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
