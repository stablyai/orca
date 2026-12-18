import { workspaceNavigationTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import {
  navigateWithActivation,
  invalidateWorkspaceNavigation
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import type { Activation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { ORPHAN_WORKTREE_ID } from '../../../../../../shared/terminal/pty/orphan-worktree-id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../../../../shared/workspace/identity/person-workspace-key'
import { UNATTRIBUTED_REPO_ID } from '../workspace-attribution/merge-snapshot-and-sessions'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { locateTerminalTab } from '@/store/terminals/ownership/terminal-tab-location'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { resolveResourceManagerWorktreeTarget } from './resource-manager-worktree-target'
import { navigateResourceSessionToTab } from './resource-session-navigation'

function isOrphan(worktreeId: string): boolean {
  return worktreeId === ORPHAN_WORKTREE_ID || worktreeId.startsWith(`${UNATTRIBUTED_REPO_ID}::`)
}

function resolveTarget(worktreeId: string) {
  if (isOrphan(worktreeId)) {
    return null
  }
  const physical = physicalWorkspaceOf(worktreeId)
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(physical)
  if (scope?.type === 'folder') {
    const result = resolveQualifiedIndexedFolderWorkspace(state, scope.folderWorkspaceId)
    return result.kind === 'selected' ? { id: physical, hostId: result.value.hostId } : null
  }
  return resolveResourceManagerWorktreeTarget(
    worktreeId,
    getIndexedAllWorktrees(selectWorktreesByRepo(state))
  )
}

function navigationFor(worktreeId: string) {
  const target = resolveTarget(worktreeId)
  if (!target) {
    return null
  }
  const destination = workspaceNavigationTarget(useAppStore.getState, target.id, target.hostId)
  if (!destination.isLive()) {
    return null
  }
  return {
    isCurrent: () => {
      const current = resolveTarget(worktreeId)
      return !!current && current.hostId === target.hostId && destination.isLive()
    },
    open: ({ activateAndRevealWorkspace }: Activation) =>
      activateAndRevealWorkspace(target.id, { executionHostId: destination.executionHostId })
  }
}

export function navigateToWorktree(worktreeId: string): void {
  const navigation = navigationFor(worktreeId)
  if (navigation) {
    navigateWithActivation(navigation.open, navigation.isCurrent)
  }
}

export function navigateToTab(tabId: string, paneKey: string | null): void {
  const owner = () => locateTerminalTab(useAppStore.getState().tabsByWorktree, tabId)?.worktreeId
  const worktreeId = owner()
  const navigation = worktreeId ? navigationFor(worktreeId) : null
  if (worktreeId && !isOrphan(worktreeId) && !navigation) {
    return
  }
  const reveal = (activation?: Activation) => {
    const { tabsByWorktree, terminalLayoutsByTabId } = useAppStore.getState()
    navigateResourceSessionToTab(tabId, paneKey, {
      tabsByWorktree,
      terminalLayoutsByTabId,
      setActiveView: appStoreActions.setActiveView,
      activateAndRevealWorktree: () => activation && navigation?.open(activation),
      activateTabAndFocusPane
    })
  }
  if (navigation) {
    navigateWithActivation(reveal, () => owner() === worktreeId && navigation.isCurrent())
  } else {
    invalidateWorkspaceNavigation()
    reveal()
  }
}
