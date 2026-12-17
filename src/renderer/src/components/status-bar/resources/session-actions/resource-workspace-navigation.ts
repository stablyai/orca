import {
  activateAndRevealWorkspace,
  activateAndRevealWorktree
} from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { ORPHAN_WORKTREE_ID } from '../../../../../../shared/terminal/pty/orphan-worktree-id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../../../../shared/workspace/identity/person-workspace-key'
import { UNATTRIBUTED_REPO_ID } from '../workspace-attribution/merge-snapshot-and-sessions'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { resolveResourceManagerWorktreeTarget } from './resource-manager-worktree-target'
import { navigateResourceSessionToTab } from './resource-session-navigation'

// The lazy panel owns activation so the closed status bar can report usage without loading it.
export function navigateToWorktree(worktreeId: string): void {
  if (worktreeId === ORPHAN_WORKTREE_ID || worktreeId.startsWith(`${UNATTRIBUTED_REPO_ID}::`)) {
    return
  }
  const physical = physicalWorkspaceOf(worktreeId)
  if (parseWorkspaceKey(physical)?.type === 'folder') {
    activateAndRevealWorkspace(physical)
    return
  }
  const target = resolveResourceManagerWorktreeTarget(
    worktreeId,
    getIndexedAllWorktrees(selectWorktreesByRepo(useAppStore.getState()))
  )
  if (target) {
    activateAndRevealWorktree(worktreeId, { executionHostId: target.hostId })
  }
}

export function navigateToTab(tabId: string, paneKey: string | null): void {
  const { tabsByWorktree, terminalLayoutsByTabId } = useAppStore.getState()
  navigateResourceSessionToTab(tabId, paneKey, {
    tabsByWorktree,
    terminalLayoutsByTabId,
    setActiveView: appStoreActions.setActiveView,
    activateAndRevealWorktree: navigateToWorktree,
    activateTabAndFocusPane
  })
}
