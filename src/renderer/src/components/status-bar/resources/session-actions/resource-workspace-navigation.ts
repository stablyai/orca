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
import { getTerminalTabOwnerWorktreeIds } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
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
  if (isFloatingWorkspaceId(worktreeId)) {
    return {
      isCurrent: () => true,
      open: ({ activateAndRevealWorkspace }: Activation) =>
        activateAndRevealWorkspace(worktreeId, { executionHostId: 'local' })
    }
  }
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

function resourceTabBinding(tabId: string, paneKey: string | null) {
  const { tabsByWorktree, terminalLayoutsByTabId, ptyIdsByTabId } = useAppStore.getState()
  const [worktreeId, duplicate] = getTerminalTabOwnerWorktreeIds(tabsByWorktree, tabId)
  if (!worktreeId || duplicate !== undefined) {
    return
  }
  const [tab, other] = tabsByWorktree[worktreeId].filter((entry) => entry.id === tabId)
  if (!tab || other || (tab.worktreeId && tab.worktreeId !== worktreeId)) {
    return
  }
  const pane = paneKey && parsePaneKey(paneKey)
  const panePty =
    pane && pane.tabId === tabId
      ? terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[pane.leafId]
      : undefined
  const live = ptyIdsByTabId[tabId]
  const ptyId = panePty ?? (live?.length === 1 ? live[0] : tab.ptyId)
  return { worktreeId, createdAt: tab.createdAt, ptyId }
}

export function navigateToTab(tabId: string, paneKey: string | null): void {
  const binding = resourceTabBinding(tabId, paneKey)
  if (!binding) {
    return
  }
  const { worktreeId } = binding
  const navigation = navigationFor(worktreeId)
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
    navigateWithActivation(reveal, () => {
      const current = resourceTabBinding(tabId, paneKey)
      return (
        current?.worktreeId === worktreeId &&
        current.createdAt === binding.createdAt &&
        (!binding.ptyId || current.ptyId === binding.ptyId) &&
        navigation.isCurrent()
      )
    })
  } else if (isOrphan(worktreeId)) {
    invalidateWorkspaceNavigation()
    reveal()
  }
}
