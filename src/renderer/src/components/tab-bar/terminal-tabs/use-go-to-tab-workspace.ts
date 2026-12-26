import { useAppStore } from '@/store/index'
import { jumpToWorktreeFromSidebar } from '@/lib/workspace/activation/worktree-jump-navigation'

/** While the tab menu is open: Activity's "Go to Workspace" for the tab's workspace, else undefined. */
export function useGoToTabWorkspace(args: {
  open: boolean
  worktreeId: string
  unifiedTabId: string
}): (() => void) | undefined {
  const { open, worktreeId, unifiedTabId } = args
  // false hides the item; undefined is a known workspace without a host qualifier.
  const hostId = useAppStore((state) => {
    if (!open) {
      return false
    }
    // A hostless tab in the shown strip belongs to the active workspace's host, so a twin keeps its owner.
    const activeHostId =
      state.activeWorktreeId === worktreeId ? state.activeWorkspaceExecutionHostId : null
    const owner =
      state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === unifiedTabId)
        ?.executionHostId ??
      (activeHostId || undefined)
    return state.getKnownWorktreeById(worktreeId, owner) ? owner : false
  })
  if (hostId === false) {
    return undefined
  }
  return () => jumpToWorktreeFromSidebar(worktreeId, { executionHostId: hostId })
}
