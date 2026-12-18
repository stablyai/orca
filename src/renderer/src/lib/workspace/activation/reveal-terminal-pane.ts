import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { workspaceRevealTarget } from './workspace-navigation-target'
import { workspaceOwnerRows } from '../ownership/workspace-catalog-authority'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import {
  isTabOwnedByThisWindow,
  selectInOwnerWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'

/** Reveal through the workspace dispatcher on local/SSH/server/floating owners. Bare setActiveWorktree skips terminal view, sleeping resume and surface seeding, leaving parked SSH workspaces empty (#16731). Return false for unknown workspaces. */
export function revealTerminalPane(target: TerminalPaneRevealTarget): boolean {
  const state = useAppStore.getState()
  let { executionHostId } = target
  // Synchronous callers can bypass the IPC bridge with a bare worktree ID.
  if (!executionHostId && workspaceOwnerRows(state, target.worktreeId).length) {
    const owner = workspaceRevealTarget(useAppStore.getState, target)
    if (!owner.isLive()) {
      return false
    }
    executionHostId = owner.executionHostId
  }
  const hostId = executionHostId ?? findKnownWorktreeById(state, target.worktreeId)?.hostId
  if (
    !isTabOwnedByThisWindow(target.worktreeId, target.tabId, hostId) &&
    // Why: a tab moved to another window is drawn there; raise that window on the tab, like the tab switcher.
    selectInOwnerWindow(workspaceRefForRenderer(target.worktreeId, hostId), target.tabId)
  ) {
    return true
  }
  const activated = activateAndRevealWorkspace(
    target.worktreeId,
    executionHostId ? { executionHostId } : undefined
  )
  if (activated === false) {
    return false
  }
  activateTabAndFocusPane(target.tabId, target.leafId, { flashFocusedPane: true })
  activateTerminalTabOnOwner(target.worktreeId, target.tabId, target.leafId)
  return true
}
