import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { WorkspaceRevealOptions } from '@/lib/workspace/activation/worktree-activation-outcome'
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
export function revealTerminalPane(
  target: TerminalPaneRevealTarget,
  options?: Pick<WorkspaceRevealOptions, 'showWorkspaceList'>
): boolean {
  // Why: a null hint would key SSH/runtime workspaces as local; resolve it like setActiveWorktree.
  const hostId =
    target.executionHostId ??
    findKnownWorktreeById(useAppStore.getState(), target.worktreeId)?.hostId
  if (
    !isTabOwnedByThisWindow(target.worktreeId, target.tabId, hostId) &&
    // Why: a tab moved to another window is drawn there; raise that window on the tab, like the tab switcher.
    selectInOwnerWindow(workspaceRefForRenderer(target.worktreeId, hostId), target.tabId)
  ) {
    return true
  }
  return beginTerminalPaneReveal(target, options) !== null
}

/** Begin the reveal in the window drawing the tab. IPC needs to confirm the exact pane there. */
export function beginTerminalPaneReveal(
  target: TerminalPaneRevealTarget,
  options?: Pick<WorkspaceRevealOptions, 'showWorkspaceList'> & { collapseExpandedPane?: boolean }
): { focusPendingPane?: () => void } | null {
  const { collapseExpandedPane, ...workspaceOptions } = options ?? {}
  const activated = activateAndRevealWorkspace(target.worktreeId, {
    ...workspaceOptions,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
  })
  if (activated === false) {
    return null
  }
  const focusPendingPane = activateTabAndFocusPane(target.tabId, target.leafId, {
    flashFocusedPane: true,
    collapseExpandedPane
  })
  activateTerminalTabOnOwner(target.worktreeId, target.tabId, target.leafId)
  return { focusPendingPane }
}
