import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  isAutomaticDeselection,
  subscribeWorktreeDeselectionIntent,
  type EnclosingWorktreeRemoval
} from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { opensInThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { mayBePickedAutomatically } from '@/lib/workspace/activation/automatic-workspace-pick'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import { createWorkspaceAsleepCheck } from '@/lib/workspace/sidebar-visibility/sleeping-sweep-visibility'
import { getSidebarSleepingSweepRetainedIds } from '@/lib/workspace/sidebar-visibility/use-sleeping-sweep-retention'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { isSleepingSweepExempt } from '#shared/workspace-view/workspace-row-filters'
import {
  isRuntimeOwnedSshTargetId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isEphemeralVmRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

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

// Per-workspace runtimes die with their workspace; choosing a sibling on that host would spawn a terminal on a dead runtime.
function isHostedOnRuntimeOwnedSshTarget(
  worktree: Pick<Worktree, 'hostId' | 'repoId'>,
  repoById: Map<string, Repo>
): boolean {
  const hostIds = [
    worktree.hostId,
    repoById.get(worktree.repoId)?.executionHostId,
    repoById.get(worktree.repoId)?.connectionId
  ]
  return hostIds.some((value) => {
    if (!value) {
      return false
    }
    // connectionId is a raw target id; executionHostId/hostId are `ssh:<targetId>`.
    if (isRuntimeOwnedSshTargetId(value)) {
      return true
    }
    const parsed = parseExecutionHostId(value)
    return parsed?.kind === 'ssh' && isRuntimeOwnedSshTargetId(parsed.targetId)
  })
}

/** Cloud VMs this removal empties. Orca destroys such a VM, and its main checkout with it. */
function findEmptiedVmHostIds(state: AppState, removed: RemovedActiveRow): ExecutionHostId[] {
  const vmHostIds = removed.ownerHostIds.filter((hostId) => {
    const host = parseExecutionHostId(hostId)
    return (
      host?.kind === 'runtime' &&
      state.runtimeEnvironments.some(
        (environment) =>
          environment.id === host.environmentId && isEphemeralVmRuntimeEnvironment(environment)
      )
    )
  })
  if (vmHostIds.length === 0) {
    return []
  }
  const keptHostIds = new Set(
    getIndexedAllWorktrees(selectWorktreesByRepo(state))
      .filter(
        (worktree) =>
          worktree.id !== removed.id &&
          // A recipe can make the VM's main checkout the workspace itself.
          (!worktree.isMainWorktree || worktree.ephemeralVmCheckoutMode === 'provisioned-root') &&
          !isWorktreeRetiredByRemoval(worktree) &&
          !getDeleteStateForWorktreeHost(worktree, state.deleteStateByWorktreeId)?.isDeleting
      )
      .flatMap(worktreeOwnerHostIds)
  )
  return vmHostIds.filter((hostId) => !keptHostIds.has(hostId))
}

// Like closing a tab: the most recently visited other workspace of the project, else its main one.
function pickActiveWorktreeSuccessor(
  state: AppState,
  removed: RemovedActiveRow,
  sleepingSweepRetainedIds: ReadonlySet<string>
): Worktree | null {
  const repoById = getIndexedRepoMap(state.repos)
  // Activating clears sleep intent and seeds a terminal, so a slept row or one "Hide sleeping" hides would be woken.
  const isAsleep = createWorkspaceAsleepCheck(state, sleepingSweepRetainedIds)
  const hidesSleeping =
    state.persistedUIReady && state.workspaceSessionReady && !state.showSleepingWorkspaces
  const wouldWake = (worktree: Worktree): boolean =>
    isAsleep(worktree) &&
    (hasWorktreeSleepIntent(worktree.id) ||
      (hidesSleeping &&
        !isSleepingSweepExempt(worktree.isMainWorktree, state.alwaysShowDefaultBranchWorkspace)))
  const emptiedVmHostIds = findEmptiedVmHostIds(state, removed)
  const siblings = (selectWorktreesByRepo(state)[removed.repoId] ?? []).filter(
    (worktree) =>
      mayBePickedAutomatically(state, worktree) &&
      opensInThisWindow(worktree.id, worktree.hostId) &&
      !isHostedOnRuntimeOwnedSshTarget(worktree, repoById) &&
      !worktreeOwnerHostIds(worktree).some((hostId) => emptiedVmHostIds.includes(hostId)) &&
      !wouldWake(worktree)
  )
  const others = siblings.filter((worktree) => !worktree.isMainWorktree)
  if (others.length > 0) {
    const lastVisited = state.lastVisitedAtByWorktreeId
    return [...others].sort(
      (a, b) =>
        (getWorktreeVisitTimestamp(lastVisited, b) ?? 0) -
        (getWorktreeVisitTimestamp(lastVisited, a) ?? 0)
    )[0]
  }
  return siblings.find((worktree) => worktree.isMainWorktree) ?? null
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
function activateRemovalSuccessor(state: AppState, removed: RemovedActiveRow): boolean {
  const successor = pickActiveWorktreeSuccessor(
    state,
    removed,
    getSidebarSleepingSweepRetainedIds()
  )
  // Keep successor focus from replacing the removed row's spatial context or the user's filters.
  return Boolean(
    successor &&
    runAsAutomaticWorkspaceOpen(() =>
      activateAndRevealWorktree(successor.id, {
        revealInSidebar: false,
        clearSidebarFilters: false,
        executionHostId: successor.hostId
      })
    )
  )
}

/** Leave the active workspace once its confirmed deletion has marked it deleting. */
export function leaveActiveWorktreeBeingDeleted(
  targets: readonly Pick<Worktree, 'id' | 'hostId'>[]
): void {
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
    !activateRemovalSuccessor(state, toRemovedActiveRow(state, active))
  ) {
    state.setActiveWorktree(null)
  }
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
    queueMicrotask(() => {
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
      if (!activateRemovalSuccessor(current, removed)) {
        current.setActiveWorktree(null)
      }
    })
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
    queueMicrotask(() => {
      const state = store.getState()
      if (
        scheduled !== generation ||
        !isSelectionEmptyTerminalView(state) ||
        findListedRow(state, removed.id, removed.hostId)
      ) {
        return
      }
      witness = null
      activateRemovalSuccessor(state, removed)
    })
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
