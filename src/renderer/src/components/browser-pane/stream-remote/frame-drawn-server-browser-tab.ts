import { useAppStore } from '@/store/index'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'

/** The tab showing this page when that server's frames draw its workspace, so the page joins it there. */
export function frameDrawnServerTabIdOfPage(environmentId: string, pageId: string): string | null {
  const state = useAppStore.getState()
  for (const [worktreeId, tabs] of Object.entries(state.browserTabsByWorktree)) {
    const tab = tabs.find((entry) =>
      state.browserPagesByWorkspace[entry.id]?.some((page) => page.id === pageId)
    )
    if (tab) {
      return isFrameDrawnServerWorkspace(environmentId, worktreeId) ? tab.id : null
    }
  }
  return null
}
