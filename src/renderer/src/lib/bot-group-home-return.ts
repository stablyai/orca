import { workspaceHistoryEntryMatches } from '@/store/slices/ui/workspace-navigation-workspace-entry'
import { useAppStore } from '@/store'

/**
 * Brings a group's home up and returns the way back to the workspace it replaced, for a room main
 * then refuses. Going back does nothing once the person moved on, or when a page was in front.
 */
export function bringHomeUpWithReturn(bringHomeUp: () => void): () => void {
  const before = useAppStore.getState()
  bringHomeUp()
  const up = useAppStore.getState()
  const replaced = before.worktreeNavHistory[before.worktreeNavHistoryIndex]
  const canReturn =
    before.activeView === 'terminal' &&
    workspaceHistoryEntryMatches(
      before,
      replaced,
      before.activeWorktreeId,
      before.activeWorkspaceExecutionHostId
    ) &&
    up.worktreeNavHistory !== before.worktreeNavHistory
  return () => {
    const now = useAppStore.getState()
    if (
      canReturn &&
      now.activeView === up.activeView &&
      now.activeWorktreeId === up.activeWorktreeId &&
      now.worktreeNavHistory === up.worktreeNavHistory &&
      now.worktreeNavHistoryIndex === up.worktreeNavHistoryIndex
    ) {
      now.goBackWorktree()
    }
  }
}
