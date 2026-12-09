import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '../../../../store/index'
import { armFloatingPanelReclaimIntent } from '@/components/floating-terminal/focus/floating-workspace-focus-reclaim'
import { isFloatingWorkspacePanelFocused } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { selectFloatingVisibleTabCount } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { hasSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import { activateNeighbourOfEmptiedCell } from '@/lib/workspace/grid-view/grid-view-activation'

/** Capture panel ownership before prompts/removal blur it; run the captured reaction only after the close lands. */
export function captureWorkspaceEmptiedReaction(worktreeId: string): () => void {
  // Emptying the floating panel retains keyboard ownership; emptying a worktree leaves that worktree.
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    // A focused floating browser page counts: its <webview> is the panel's activeElement.
    const panelOwned = isFloatingWorkspacePanelFocused()
    return () => {
      if (panelOwned && selectFloatingVisibleTabCount(useAppStore.getState()) === 0) {
        armFloatingPanelReclaimIntent()
      }
    }
  }
  return () => leaveWorktreeIfEmpty(worktreeId)
}

function leaveWorktreeIfEmpty(worktreeId: string): void {
  const state = useAppStore.getState()
  if (state.activeWorktreeId !== worktreeId) {
    return
  }
  // Why: split-group closes bypass legacy Terminal.tsx; deselect the emptied worktree here or the window goes blank instead of landing.
  if (
    state.reconcileWorktreeTabModel(worktreeId).renderableTabCount === 0 &&
    !hasSplitLandingGroup(state, worktreeId)
  ) {
    // A grid cell stays on screen, empty, with its neighbour active, instead of the whole grid going away.
    if (!activateNeighbourOfEmptiedCell(worktreeId)) {
      state.setActiveWorktree(null)
    }
  }
}
