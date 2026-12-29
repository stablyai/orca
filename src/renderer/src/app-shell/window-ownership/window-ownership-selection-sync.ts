import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { mayBePickedAutomatically } from '@/lib/workspace/activation/automatic-workspace-pick'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  isWorkspacePausedForMove,
  onWorkspacesPausedForMoveResumed
} from '@/lib/workspace/sleep/move-paused-workspaces'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  isWorkspaceOwnedByThisWindow,
  currentWindowWorkspaceRef,
  isProjectWindow,
  isSecondarySidebarWindow,
  isTabWindow,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { rekeyActiveSelectionForMigratedLocalWorktrees } from './rekey-migrated-local-selection'

type OwnedSuccessor = {
  readonly id: string
  readonly hostId: ExecutionHostId | null
}

function isAvailableWorktree(state: AppState, worktree: Worktree): boolean {
  return !worktree.isArchived && mayBePickedAutomatically(state, worktree)
}

function pickOwnedSuccessorWorkspace(state: AppState, departedId: string): OwnedSuccessor | null {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const departedRepoId = departedId.includes('::') ? getRepoIdFromWorktreeId(departedId) : null
  const lastVisited = state.lastVisitedAtByWorktreeId
  const isEligibleWorktree = (worktree: Worktree): boolean =>
    worktree.id !== departedId &&
    isAvailableWorktree(state, worktree) &&
    isWorkspaceOwnedByThisWindow(worktree.id, worktree.hostId)

  const pickBest = (
    candidates: readonly { id: string; hostId?: ExecutionHostId; isMainWorktree?: boolean }[]
  ): OwnedSuccessor | null => {
    if (candidates.length === 0) {
      return null
    }
    const sorted = [...candidates].sort((a, b) => {
      const timeDiff =
        (getWorktreeVisitTimestamp(lastVisited, b) ?? 0) -
        (getWorktreeVisitTimestamp(lastVisited, a) ?? 0)
      if (timeDiff !== 0) {
        return timeDiff
      }
      return Number(Boolean(a.isMainWorktree)) - Number(Boolean(b.isMainWorktree))
    })
    const best = sorted[0]
    return best ? { id: best.id, hostId: best.hostId ?? null } : null
  }

  if (departedRepoId) {
    const siblings = (worktreesByRepo[departedRepoId] ?? []).filter(isEligibleWorktree)
    const sibling = pickBest(siblings)
    if (sibling) {
      return sibling
    }
  }

  const allOwned = Object.values(worktreesByRepo).flat().filter(isEligibleWorktree)
  const anyWorktree = pickBest(allOwned)
  if (anyWorktree) {
    return anyWorktree
  }

  for (const folder of selectFolderWorkspaces(state)) {
    const key = folderWorkspaceKey(folder.id)
    const hostId = folder.executionHostId ?? null
    if (
      key !== departedId &&
      !isWorkspacePausedForMove(key) &&
      isWorkspaceOwnedByThisWindow(key, hostId)
    ) {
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
  let syncing = false
  let deferred: { id: string; hostId: ExecutionHostId } | null = null
  const alignSelection = (): void => {
    if (syncing) {
      return
    }
    syncing = true
    try {
      rekeyActiveSelectionForMigratedLocalWorktrees(deferred)
      const state = useAppStore.getState()
      if (!state.workspaceSessionReady) {
        return
      }
      if (isTabWindow()) {
        if (state.activeView !== 'terminal') {
          state.setActiveView('terminal')
        }
        const claim = currentWindowWorkspaceRef()
        if (
          claim &&
          !isWorkspacePausedForMove(claim.workspaceKey) &&
          (state.activeWorktreeId !== claim.workspaceKey ||
            (state.activeWorkspaceExecutionHostId ?? null) !== claim.hostId)
        ) {
          activateAndRevealWorkspace(claim.workspaceKey, {
            executionHostId: claim.hostId,
            revealInSidebar: false,
            fromOwnerRouting: true,
            providesInitialSurface: true
          })
        }
        return
      }
      if (isProjectWindow() || isSecondarySidebarWindow()) {
        // Project, bot, workspace, and mixed sidebar windows reconcile selection through set-window-selection-sync.
        return
      }
      const activeId = state.activeWorktreeId
      const hostId = state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID
      if (activeId && isWorkspaceOwnedByThisWindow(activeId, hostId)) {
        return
      }
      const departed = activeId ? { id: activeId, hostId } : deferred
      if (
        state.activeView === 'terminal' &&
        departed !== null &&
        state.activePendingCreationId === null
      ) {
        deferred = null
        if (!activeId && isWorkspaceOwnedByThisWindow(departed.id, departed.hostId)) {
          const returned = state.getKnownWorktreeById(departed.id, departed.hostId)
          if (returned && isAvailableWorktree(state, returned)) {
            const restored = activateAndRevealWorkspace(departed.id, {
              executionHostId: departed.hostId,
              revealInSidebar: false
            })
            const live = useAppStore.getState()
            if (restored || live.activeWorktreeId || live.activePendingCreationId) {
              return
            }
          }
        }
        const successor = pickOwnedSuccessorWorkspace(useAppStore.getState(), departed.id)
        if (successor) {
          activateAndRevealWorkspace(successor.id, {
            ...(successor.hostId ? { executionHostId: successor.hostId } : {}),
            revealInSidebar: false
          })
        }
      } else if (!state.activePendingCreationId) {
        deferred = departed
      }
      const live = useAppStore.getState()
      const { activeWorktreeId: id, activeWorkspaceExecutionHostId: host } = live
      if (activeId && id === activeId && host === state.activeWorkspaceExecutionHostId) {
        if (!live.activePendingCreationId) {
          live.setActiveWorktree(null)
          return
        }
        useAppStore.setState({
          activeWorktreeId: null,
          activeWorkspaceKey: null,
          activeWorkspaceExecutionHostId: null
        })
      }
    } finally {
      syncing = false
    }
  }

  const reconcileSelection = (): void => runAsAutomaticWorkspaceOpen(alignSelection)

  const unsubscribeSnapshot = subscribeWindowOwnershipSnapshot(reconcileSelection)
  const unsubscribeStore = useAppStore.subscribe((next, prev) => {
    if (!next.workspaceSessionReady || next.activeWorktreeId || next.activePendingCreationId) {
      deferred = null
    } else if (deferred && next.activeView === 'terminal' && prev.activeView !== 'terminal') {
      // Switching between pages can briefly pass through terminal.
      queueMicrotask(() => deferred && reconcileSelection())
    }
    if (
      next.workspaceSessionReady &&
      (!prev.workspaceSessionReady ||
        (isTabWindow() &&
          (next.activeWorktreeId !== prev.activeWorktreeId ||
            next.activeView !== prev.activeView ||
            selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev) ||
            selectFolderWorkspaces(next) !== selectFolderWorkspaces(prev))))
    ) {
      reconcileSelection()
    }
  })

  reconcileSelection()
  unsubs.push(
    unsubscribeSnapshot,
    unsubscribeStore,
    onWorkspacesPausedForMoveResumed(reconcileSelection)
  )
  unsubs.push(() => {
    deferred = null
  })
}
