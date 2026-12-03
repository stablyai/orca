import { isViewEntry } from '@/store/slices/ui/workspace-navigation-history'
import { useAppStore } from '@/store'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

export function reopenClosedWorkspaceTab(
  activeWorktreeId: string | null,
  floatingWorkspaceFocused = false
): void {
  const state = useAppStore.getState()
  // A focused floating panel owns tab shortcuts; its reopen stack is separate from the workspace behind it.
  if (floatingWorkspaceFocused) {
    state.reopenClosedTab(FLOATING_TERMINAL_WORKTREE_ID)
    return
  }
  // Closing the last tab lands on welcome without discarding the workspace navigation entry.
  const previous = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
  const worktreeId =
    activeWorktreeId ?? (typeof previous === 'string' && !isViewEntry(previous) ? previous : null)
  if (!worktreeId || !state.reopenClosedTab(worktreeId)) {
    return
  }
  if (!activeWorktreeId) {
    // Same activation as history replay: entries may be folder workspace keys, and this is a user open.
    activateAndRevealWorkspace(worktreeId, { navigationIntent: 'user-open' })
  }
}
