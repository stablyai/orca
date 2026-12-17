import type { activateAndRevealWorktree } from './worktree-activation'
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
import { withWorktreeActivation } from './lazy-worktree-activation'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { getSidebarSleepingSweepRetainedIds } from '@/components/sidebar/worktree-list/listing/use-sleeping-sweep-retention'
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

/** False when there is no successor or its activation is refused. */
function activateRemovalSuccessor(
  state: AppState,
  removed: RemovedActiveRow,
  activate: typeof activateAndRevealWorktree
): boolean {
  const successor = pickActiveWorktreeSuccessor(
    state,
    removed,
    getSidebarSleepingSweepRetainedIds()
  )
  // Keep successor focus from replacing the removed row's spatial context.
  return Boolean(
    successor &&
    activate(successor.id, {
      revealInSidebar: false,
      executionHostId: successor.hostId
    })
  )
}

/** Leave the active workspace once its confirmed deletion has marked it deleting. */
export function leaveActiveWorktreeBeingDeleted(
  targets: readonly Pick<Worktree, 'id' | 'hostId'>[]
): void {
  withWorktreeActivation(({ activateAndRevealWorktree }) => {
    const state = useAppStore.getState()
    const active = showsWorkspaceTerminal(state) ? listedActiveWorktree(state) : null
    if (
      !active ||
      !getDeleteStateForWorktreeHost(active, state.deleteStateByWorktreeId)?.isDeleting
    ) {
      return
    }
    const activeIdentity = getWorktreeHostIdentity(active)
    if (
      targets.some((target) => getWorktreeHostIdentity(target) === activeIdentity) &&
      !activateRemovalSuccessor(state, toRemovedActiveRow(state, active), activateAndRevealWorktree)
    ) {
      state.setActiveWorktree(null)
    }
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
  const retireAcceptedSelection = (state: AppState): boolean => {
    const row = listedActiveWorktree(state)
    const removed = row && isWorktreeRetiredByRemoval(row) ? toRemovedActiveRow(state, row) : null
    if (!removed || isScoped(removed)) {
      return false
    }
    const scheduled = ++generation
    queueMicrotask(() =>
      withWorktreeActivation(({ activateAndRevealWorktree }) => {
        const current = store.getState()
        const active = findListedRow(current, removed.id, removed.hostId)
        if (
          generation !== scheduled ||
          !showsWorkspaceTerminal(current) ||
          current.activeWorktreeId !== removed.id ||
          current.activeWorkspaceExecutionHostId !== removed.hostId ||
          !active ||
          !isWorktreeRetiredByRemoval(active)
        ) {
          return
        }
        witness = null
        if (!activateRemovalSuccessor(current, removed, activateAndRevealWorktree)) {
          current.setActiveWorktree(null)
        }
      })
    )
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
    const removed = witness
    const scheduled = ++generation
    // Let removal’s synchronous follow-up writes finish before rechecking.
    queueMicrotask(() =>
      withWorktreeActivation(({ activateAndRevealWorktree }) => {
        const state = store.getState()
        if (
          scheduled !== generation ||
          !isSelectionEmptyTerminalView(state) ||
          findListedRow(state, removed.id, removed.hostId)
        ) {
          return
        }
        witness = null
        activateRemovalSuccessor(state, removed, activateAndRevealWorktree)
      })
    )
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
