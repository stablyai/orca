import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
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

/** Map host terminal IDs to prefixed client mirrors before reveal; leaf IDs remain stable. */
function toWindowTabId(tabId: string, environmentId: string | null): string {
  return environmentId && !isWebTerminalSurfaceTabId(tabId)
    ? toWebTerminalSurfaceTabId(tabId)
    : tabId
}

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
  const activated = activateAndRevealWorkspace(target.worktreeId, {
    ...options,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
  })
  if (activated === false) {
    return false
  }
  const host = parseExecutionHostId(target.executionHostId)
  const explicitEnvironmentId = host
    ? host.kind === 'runtime'
      ? host.environmentId
      : null
    : undefined
  const environmentId =
    explicitEnvironmentId === undefined
      ? runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), target.worktreeId)
      : explicitEnvironmentId
  const existingTab = useAppStore
    .getState()
    .tabsByWorktree[target.worktreeId]?.some((tab) => tab.id === target.tabId)
  const tabId = existingTab ? target.tabId : toWindowTabId(target.tabId, environmentId)
  activateTabAndFocusPane(tabId, target.leafId, { flashFocusedPane: true })
  activateTerminalTabOnOwner(target.worktreeId, tabId, target.leafId, explicitEnvironmentId)
  return true
}
