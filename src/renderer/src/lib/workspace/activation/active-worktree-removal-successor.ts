import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  isAutomaticDeselection,
  subscribeWorktreeDeselectionIntent,
  type EnclosingWorktreeRemoval
} from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { captureWorkspaceNavigation, runWorkspaceFallback } from './deferred-workspace-navigation'
import { withWorktreeActivation } from './lazy-worktree-activation'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { getSidebarSleepingSweepRetainedIds } from '@/components/sidebar/worktree-list/listing/sleeping-sweep-retained-ids'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import { pickActiveWorktreeSuccessor } from './pick-active-worktree-successor'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

export { pickActiveWorktreeSuccessor }

type RemovedActiveRow = {
  id: string
  hostId: ExecutionHostId | null
  repoId: string
  ownerHostIds: ExecutionHostId[]
}

function findListedRow(
  state: Pick<AppState, 'worktreesByRepo' | 'repos'>,
  worktreeId: string,
  hostId: ExecutionHostId | null
) {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const rows = selectWorktreesByRepo(state)[repoId] ?? []
  if (!hostId) {
    return rows.find((row) => row.id === worktreeId)
  }
  return findIndexedWorktreeOwnerForHost(selectWorktreesByRepo(state), worktreeId, hostId)
}

function showsWorkspaceTerminal(state: AppState): boolean {
  return state.activeView === 'terminal' && state.activePendingCreationId === null
}

function listedActiveWorktree(state: AppState): Worktree | null {
  const id = state.activeWorktreeId
  return (id && findListedRow(state, id, state.activeWorkspaceExecutionHostId)) || null
}

function toRemovedActiveRow(state: AppState, row: Worktree): RemovedActiveRow {
  return {
    id: row.id,
    hostId: state.activeWorkspaceExecutionHostId,
    repoId: row.repoId,
    ownerHostIds: worktreeOwnerHostIds(row)
  }
}

function removalSuccessor(state: AppState, removed: RemovedActiveRow): Worktree | null {
  return pickActiveWorktreeSuccessor(state, removed, getSidebarSleepingSweepRetainedIds())
}

function activateRemovalSuccessor(
  getState: () => AppState,
  removed: RemovedActiveRow,
  isCurrent: () => boolean,
  clearSelection: () => void
): void {
  const first = removalSuccessor(getState(), removed)
  if (!first) {
    clearSelection()
    return
  }
  let successor = first
  const stillNeeded = () => {
    if (!isCurrent()) {
      return false
    }
    const current = removalSuccessor(getState(), removed)
    if (!current) {
      clearSelection()
      return false
    }
    successor = current
    return true
  }
  withWorktreeActivation(({ activateAndRevealWorktree }) => {
    const opened = activateAndRevealWorktree(successor.id, {
      revealInSidebar: false,
      executionHostId: successor.hostId
    })
    if (!opened) {
      clearSelection()
    }
  }, stillNeeded)
}

/** Leave the active workspace once its confirmed deletion has marked it deleting. */
export function leaveActiveWorktreeBeingDeleted(
  targets: readonly Pick<Worktree, 'id' | 'hostId'>[]
): void {
  const state = useAppStore.getState()
  const active = showsWorkspaceTerminal(state) ? listedActiveWorktree(state) : null
  if (
    !active ||
    !targets.some((target) => getWorktreeHostIdentity(target) === getWorktreeHostIdentity(active))
  ) {
    return
  }
  const removed = toRemovedActiveRow(state, active)
  const isCurrent = captureWorkspaceNavigation(() => {
    const current = useAppStore.getState()
    const row = listedActiveWorktree(current)
    return (
      showsWorkspaceTerminal(current) &&
      current.activeWorkspaceExecutionHostId === removed.hostId &&
      !!row &&
      getWorktreeHostIdentity(row) === getWorktreeHostIdentity(active) &&
      getDeleteStateForWorktreeHost(row, current.deleteStateByWorktreeId)?.isDeleting === true
    )
  })
  runWorkspaceFallback(isCurrent, () => {
    activateRemovalSuccessor(useAppStore.getState, removed, isCurrent, () => {
      useAppStore.getState().setActiveWorktree(null)
    })
  })
}

function isSelectionEmptyTerminalView(state: AppState): boolean {
  return showsWorkspaceTerminal(state) && state.activeWorktreeId === null
}

/** Focus a successor once the active row is gone and selection is empty. Remember the last listed active row because removal and selection clearing can arrive in either order. */
export function installActiveWorktreeRemovalSuccessor(store = useAppStore): () => void {
  let witness: RemovedActiveRow | null = null
  let generation = 0
  const scopes = new Set<EnclosingWorktreeRemoval>()
  const matchesScope = (row: RemovedActiveRow, scope: EnclosingWorktreeRemoval): boolean =>
    row.ownerHostIds.includes(scope.hostId) && (!scope.repoId || scope.repoId === row.repoId)
  const isScoped = (row: RemovedActiveRow): boolean =>
    [...scopes].some((scope) => matchesScope(row, scope))
  const observe = (): RemovedActiveRow | null => {
    const state = store.getState()
    const row = showsWorkspaceTerminal(state) ? listedActiveWorktree(state) : null
    const listed = row ? toRemovedActiveRow(state, row) : null
    return listed && !isScoped(listed) ? listed : null
  }
  witness = observe()
  const scheduleSuccessor = (removed: RemovedActiveRow, retiring: boolean): void => {
    const scheduled = ++generation
    const isCurrent = captureWorkspaceNavigation(() => {
      const state = store.getState()
      if (scheduled !== generation || !showsWorkspaceTerminal(state) || isScoped(removed)) {
        return false
      }
      const row = findListedRow(state, removed.id, removed.hostId)
      return retiring
        ? state.activeWorktreeId === removed.id &&
            state.activeWorkspaceExecutionHostId === removed.hostId &&
            !!row &&
            isWorktreeRetiredByRemoval(row)
        : state.activeWorktreeId === null && !row
    })
    const clearSelection = () => {
      witness = null
      if (retiring) {
        store.getState().setActiveWorktree(null)
      }
    }
    runWorkspaceFallback(isCurrent, () => {
      if (retiring && !removalSuccessor(store.getState(), removed)) {
        clearSelection()
        return
      }
      // Let removal's synchronous follow-up writes finish before opening the successor.
      queueMicrotask(() => {
        if (isCurrent()) {
          activateRemovalSuccessor(store.getState, removed, isCurrent, clearSelection)
        }
      })
    })
  }
  const retireAcceptedSelection = (state: AppState): boolean => {
    const row = listedActiveWorktree(state)
    const removed = row && isWorktreeRetiredByRemoval(row) ? toRemovedActiveRow(state, row) : null
    if (!removed || isScoped(removed)) {
      return false
    }
    scheduleSuccessor(removed, true)
    return true
  }
  const unsubscribeIntent = subscribeWorktreeDeselectionIntent((scope, entering) => {
    if (!scope || entering) {
      if (scope) {
        scopes.add(scope)
      }
      if (!scope || (witness && isScoped(witness))) {
        witness = null
        generation += 1
      }
    } else {
      scopes.delete(scope)
      const current = observe()
      if (!witness && current && matchesScope(current, scope)) {
        witness = current
      }
    }
  })
  const unsubscribe = store.subscribe((next, prev) => {
    if (
      next.activeWorktreeId === prev.activeWorktreeId &&
      next.activeWorkspaceExecutionHostId === prev.activeWorkspaceExecutionHostId &&
      selectWorktreesByRepo(next) === selectWorktreesByRepo(prev) &&
      next.activeView === prev.activeView &&
      next.activePendingCreationId === prev.activePendingCreationId
    ) {
      return
    }
    const selectionChanged =
      next.activeWorktreeId !== null &&
      (next.activeWorktreeId !== prev.activeWorktreeId ||
        next.activeWorkspaceExecutionHostId !== prev.activeWorkspaceExecutionHostId)
    const navigated =
      selectionChanged ||
      next.activeView !== prev.activeView ||
      next.activePendingCreationId !== prev.activePendingCreationId
    if (navigated) {
      witness = null
      generation += 1
    }
    if (!showsWorkspaceTerminal(next)) {
      return
    }
    if (next.activeWorktreeId !== null) {
      if (retireAcceptedSelection(next)) {
        return
      }
      const listed = observe()
      // An unlisted pointer to the witness is a row dropped before its selection clears.
      if (listed || witness?.id !== next.activeWorktreeId) {
        witness = listed
      }
      return
    }
    if (!witness) {
      return
    }
    const witnessListed = Boolean(findListedRow(next, witness.id, witness.hostId))
    const rowDropped = Boolean(findListedRow(prev, witness.id, witness.hostId)) && !witnessListed
    const userCleared = prev.activeWorktreeId !== null && !rowDropped && !isAutomaticDeselection()
    if (userCleared || !isSelectionEmptyTerminalView(next)) {
      witness = null
      generation += 1
      return
    }
    if (witnessListed) {
      return
    }
    scheduleSuccessor(witness, false)
  })
  if (store.getState().activeView === 'terminal') {
    retireAcceptedSelection(store.getState())
  }
  return () => {
    generation += 1
    unsubscribeIntent()
    unsubscribe()
  }
}
