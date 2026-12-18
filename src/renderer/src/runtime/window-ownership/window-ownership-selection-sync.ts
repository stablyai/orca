import {
  isWorkspaceOwnedByThisWindow,
  currentWindowWorkspaceRef,
  isSetWindow,
  isTabWindow,
  isWorkspaceWindow,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { createOwnershipActivation, pickOwnedWorktree } from './owned-worktree-successor'
import { rekeyActiveSelectionForMigratedLocalWorktrees } from './rekey-migrated-local-selection'

function pickOwnedSuccessorWorkspace(state: AppState, departedId: string) {
  const repoId = departedId.includes('::') ? getRepoIdFromWorktreeId(departedId) : null
  const worktree = pickOwnedWorktree(state, departedId, repoId)
  if (worktree) {
    return worktree
  }

  for (const folder of selectFolderWorkspaces(state)) {
    const key = folderWorkspaceKey(folder.id)
    const hostId = folder.executionHostId ?? null
    if (key !== departedId && isWorkspaceOwnedByThisWindow(key, hostId)) {
      return { id: key, hostId }
    }
  }

  return null
}

/**
 * Keep each window's active workspace aligned with live ownership:
 * - workspace and tab windows always display their claimed workspace;
 * - source windows switch to an owned successor (else empty) when their active workspace moves out.
 */
export function installWindowOwnershipSelectionSync(unsubs: (() => void)[]): void {
  const tabWindow = isTabWindow()
  const pendingTabClaim = (state: AppState) => {
    const claim = currentWindowWorkspaceRef()
    return claim &&
      (state.activeWorktreeId !== claim.workspaceKey ||
        (state.activeWorkspaceExecutionHostId ?? null) !== claim.hostId)
      ? claim
      : null
  }
  const departedSelection = (state: AppState) =>
    state.activeWorktreeId !== null &&
    !isWorkspaceOwnedByThisWindow(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
  const { activate, isPending, deferToNotifiedNavigation } = createOwnershipActivation(
    unsubs,
    () => reconcileSelection(),
    () => {
      const state = useAppStore.getState()
      return (
        state.workspaceSessionReady &&
        state.activeView === 'terminal' &&
        (tabWindow ? !!pendingTabClaim(state) : departedSelection(state))
      )
    },
    tabWindow
  )
  let syncing = false
  const reconcileSelection = (): void => {
    if (syncing) {
      return
    }
    syncing = true
    try {
      rekeyActiveSelectionForMigratedLocalWorktrees()
      const state = useAppStore.getState()
      if (!state.workspaceSessionReady) {
        return
      }
      if (tabWindow) {
        if (state.activeView !== 'terminal') {
          state.setActiveView('terminal')
        }
        const claim = pendingTabClaim(state)
        if (claim) {
          activate(claim.workspaceKey, claim.hostId, {
            fromOwnerRouting: true,
            providesInitialSurface: true
          })
        }
        return
      }
      if (isSetWindow() || isWorkspaceWindow()) {
        // Project, bot, and lineage-rooted workspace windows reconcile selection through set-window-selection-sync.
        return
      }
      const activeId = state.activeWorktreeId
      if (state.activeView === 'terminal' && activeId !== null && departedSelection(state)) {
        if (deferToNotifiedNavigation()) {
          return
        }
        const successor = pickOwnedSuccessorWorkspace(state, activeId)
        if (successor) {
          activate(successor.id, successor.hostId)
        } else {
          state.setActiveWorktree(null)
        }
      }
    } finally {
      syncing = false
    }
  }

  const unsubscribeSnapshot = subscribeWindowOwnershipSnapshot(reconcileSelection)
  const unsubscribeStore = useAppStore.subscribe((next, prev) => {
    if (
      next.workspaceSessionReady &&
      (!prev.workspaceSessionReady ||
        ((tabWindow || isPending()) &&
          (next.activeWorktreeId !== prev.activeWorktreeId ||
            next.activeWorkspaceExecutionHostId !== prev.activeWorkspaceExecutionHostId ||
            next.activeView !== prev.activeView ||
            next.deleteStateByWorktreeId !== prev.deleteStateByWorktreeId ||
            selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev) ||
            selectFolderWorkspaces(next) !== selectFolderWorkspaces(prev))))
    ) {
      reconcileSelection()
    }
  })

  reconcileSelection()
  unsubs.push(unsubscribeSnapshot, unsubscribeStore)
}
