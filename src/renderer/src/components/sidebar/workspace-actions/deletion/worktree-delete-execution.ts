import { useAppStore } from '@/store'
import { StrictDescendantPathIndex } from '@/lib/workspace/paths/strict-descendant-path-index'
import { shareUnreadableRefusal } from '@/runtime/repo-hooks/unreadable-archive-refusal'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import type { Worktree } from '#shared/worktree/types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '#shared/worktree/host-qualified-identity'
import { toWorktreeRemovalTarget } from '@/lib/workspace/ownership/worktree-operation-route'
import type { WorktreeRemovalTarget } from '#shared/worktree/removal/removal'
import { showWorkspaceListChangedToast } from '../../worktree-list/listing/stale-workspace-list-toast'
import type { PreservedBranchCleanup } from '#shared/git/branches/preserved-branch-cleanup'
import {
  isConfirmedWorktree,
  type WorktreeDeleteIdentity,
  type WorktreeDeleteSource,
  type WorktreeDeleteWithToastOptions
} from './worktree-delete-request'
import { beginWorktreeSnapshotPruneBatch } from './worktree-snapshot-prune-batch'
import { runWorktreeDeleteWithToast } from './run-worktree-delete-with-toast'
import { showLazyPreservedBranchBatchToast } from './preserved-branches/load-preserved-branch-batch-toast'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'

function clearWorktreeDeleteTargetState(target: Pick<Worktree, 'id' | 'hostId'>): void {
  const state = useAppStore.getState()
  if (target.hostId) {
    state.clearWorktreeDeleteState(target.id, target.hostId)
  } else {
    state.clearWorktreeDeleteState(target.id)
  }
}

type WorktreeDeleteTarget = WorktreeDeleteSource & Pick<Worktree, 'displayName' | 'repoId' | 'path'>

function getDeleteHost(target: Pick<Worktree, 'hostId'>): string {
  return target.hostId ?? LOCAL_EXECUTION_HOST_ID
}

type DeleteOrderEdge = {
  prerequisite: WorktreeDeleteTarget
  dependent: WorktreeDeleteTarget
  isLineage: boolean
}

type DeletePlan = {
  order: WorktreeDeleteTarget[]
  /** Targets that settle first; a kept prerequisite keeps its dependent. */
  prerequisitesByTarget: Map<WorktreeDeleteTarget, Set<WorktreeDeleteTarget>>
}

/** Nested and lineage children leave before their parents; nesting wins when lineage contradicts it. */
function planDeleteOrder(
  deepestFirst: readonly WorktreeDeleteTarget[],
  lineageChildrenByTarget: ReadonlyMap<WorktreeDeleteTarget, readonly WorktreeDeleteTarget[]>
): DeletePlan {
  // Directory dependencies cross repositories, but never execution hosts; lineage crosses both.
  const nested = new StrictDescendantPathIndex<WorktreeDeleteTarget>(
    (host, path) => `${host}\0${path}`
  )
  for (const target of deepestFirst) {
    nested.add(target, getDeleteHost(target))
  }
  const prerequisitesByTarget = new Map<WorktreeDeleteTarget, Set<WorktreeDeleteTarget>>()
  const unmetByTarget = new Map<WorktreeDeleteTarget, Set<DeleteOrderEdge>>()
  const dependentsByTarget = new Map<WorktreeDeleteTarget, DeleteOrderEdge[]>()
  const ready: WorktreeDeleteTarget[] = []
  for (const dependent of deepestFirst) {
    const nestedChildren = nested.findBlockingDescendants(dependent.path, getDeleteHost(dependent))
    const prerequisites = new Set(nestedChildren)
    const edges = nestedChildren.map((prerequisite) => ({
      prerequisite,
      dependent,
      isLineage: false
    }))
    for (const prerequisite of lineageChildrenByTarget.get(dependent) ?? []) {
      if (!prerequisites.has(prerequisite)) {
        prerequisites.add(prerequisite)
        edges.push({ prerequisite, dependent, isLineage: true })
      }
    }
    prerequisitesByTarget.set(dependent, prerequisites)
    unmetByTarget.set(dependent, new Set(edges))
    if (edges.length === 0) {
      ready.push(dependent)
    }
    for (const edge of edges) {
      const dependents = dependentsByTarget.get(edge.prerequisite)
      if (dependents) {
        dependents.push(edge)
      } else {
        dependentsByTarget.set(edge.prerequisite, [edge])
      }
    }
  }
  const satisfy = (edge: DeleteOrderEdge): void => {
    const unmet = unmetByTarget.get(edge.dependent)
    if (unmet?.delete(edge) && unmet.size === 0) {
      ready.push(edge.dependent)
    }
  }
  const order: WorktreeDeleteTarget[] = []
  const placed = new Set<WorktreeDeleteTarget>()
  let readyIndex = 0
  while (order.length < deepestFirst.length) {
    const next = ready[readyIndex]
    if (next) {
      readyIndex += 1
      placed.add(next)
      order.push(next)
      for (const edge of dependentsByTarget.get(next) ?? []) {
        satisfy(edge)
      }
      continue
    }
    // Every unplaced target waits on another unplaced one, so following those waits closes a cycle.
    const walk: DeleteOrderEdge[] = []
    const walkIndexByTarget = new Map<WorktreeDeleteTarget, number>()
    let target = deepestFirst.find((candidate) => !placed.has(candidate))
    while (target && !walkIndexByTarget.has(target)) {
      walkIndexByTarget.set(target, walk.length)
      const [edge] = unmetByTarget.get(target) ?? []
      walk.push(edge)
      target = edge.prerequisite
    }
    // Nesting alone is acyclic, so the cycle has a lineage edge to give up.
    const cycleStart = target ? walkIndexByTarget.get(target) : undefined
    const dropped = walk.slice(cycleStart).find((edge) => edge.isLineage)
    if (!dropped) {
      throw new Error('Directory nesting cannot form a delete-order cycle')
    }
    prerequisitesByTarget.get(dropped.dependent)?.delete(dropped.prerequisite)
    satisfy(dropped)
  }
  return { order, prerequisitesByTarget }
}

export async function runWorktreeDeletesInParallel(
  targets: readonly WorktreeDeleteTarget[],
  {
    mayForce,
    skipArchiveFor,
    ...options
  }: WorktreeDeleteWithToastOptions & {
    /** Narrows `force` to the targets whose changes the user confirmed. */
    mayForce?: (target: WorktreeDeleteTarget) => boolean
    /** Only the workspace whose script failed; its children still run theirs. */
    skipArchiveFor?: WorktreeDeleteIdentity
  } = {},
  /** Delete with Descendants: each child's lineage parent, which must wait for the child and stay if it stays. */
  lineageParentIdentityByIdentity?: ReadonlyMap<HostScopedWorktreeKey, HostScopedWorktreeKey>
): Promise<WorktreeRemovalTarget[]> {
  const startedAt = performance.now()
  // A destructive command must run once per identity even if a refresh duplicated rows.
  const targetsByIdentity = new Map(
    targets.map((target) => [getWorktreeHostIdentity(target), target])
  )
  const uniqueTargets = Array.from(targetsByIdentity.values())
  const { repos } = useAppStore.getState()
  const removalTarget = (row: WorktreeDeleteTarget) => toWorktreeRemovalTarget({ repos }, row)
  const lineageChildrenByTarget = new Map<WorktreeDeleteTarget, WorktreeDeleteTarget[]>()
  for (const [childIdentity, parentIdentity] of lineageParentIdentityByIdentity ?? []) {
    const child = targetsByIdentity.get(childIdentity)
    const parent = targetsByIdentity.get(parentIdentity)
    if (!child || !parent) {
      continue
    }
    const children = lineageChildrenByTarget.get(parent)
    if (children) {
      children.push(child)
    } else {
      lineageChildrenByTarget.set(parent, [child])
    }
  }
  // Children must leave first or Git rejects their registered ancestor.
  const { order, prerequisitesByTarget } = planDeleteOrder(
    uniqueTargets.toSorted((a, b) => b.path.length - a.path.length),
    lineageChildrenByTarget
  )
  // Mark all targets up front so the sidebar shows progress and no target is picked as the successor.
  useAppStore
    .getState()
    .markWorktreesDeleting(uniqueTargets.map((target) => (target.hostId ? target : target.id)))
  // Switch away now so the user never watches the active workspace's terminals being killed.
  leaveActiveWorktreeBeingDeleted(uniqueTargets)
  const preservedBranches: PreservedBranchCleanup[] = []
  // Failure toasts keep this callback, so it must not capture a host group's blockers.
  const onPreservedBranch = (branch: PreservedBranchCleanup): void => {
    preservedBranches.push(branch)
    options.onPreservedBranch?.(branch)
  }
  const aggregatePreservedBranches = uniqueTargets.length > 1
  let listChanged = false
  const pendingSnapshotPruneBatch =
    uniqueTargets.length > 1 ? beginWorktreeSnapshotPruneBatch() : null
  const snapshotPruneBatch = pendingSnapshotPruneBatch ? await pendingSnapshotPruneBatch : null
  const deletionTailByWorktreeId = new Map<string, Promise<void>>()
  const runInWorktreeDeleteTurn = async <T>(
    worktreeId: string,
    operation: () => Promise<T>
  ): Promise<T> => {
    const previous = deletionTailByWorktreeId.get(worktreeId)
    let releaseTurn: () => void = () => {}
    const turn = new Promise<void>((resolve) => {
      releaseTurn = resolve
    })
    const tail = previous ? previous.then(() => turn) : turn
    deletionTailByWorktreeId.set(worktreeId, tail)
    if (previous) {
      await previous
    }
    try {
      return await operation()
    } finally {
      releaseTurn()
      if (deletionTailByWorktreeId.get(worktreeId) === tail) {
        deletionTailByWorktreeId.delete(worktreeId)
      }
    }
  }
  const deletedIdentities = new Set<string>()
  // Each settles to whether the target, or a descendant that must keep it, is still present.
  const keptByTarget = new Map<WorktreeDeleteTarget, Promise<boolean>>()
  const repoTailByHostRepo = new Map<string, Promise<boolean>>()
  try {
    for (const target of order) {
      const host = getDeleteHost(target)
      // Local hosts own per-repo cleanup locks and delete limits; SSH and older paired hosts
      // still need same-repo serialization here to avoid racing ref locks (#2259).
      const hostRepo = host === LOCAL_EXECUTION_HOST_ID ? undefined : `${host}\0${target.repoId}`
      const repoTail = hostRepo ? repoTailByHostRepo.get(hostRepo) : undefined
      const prerequisitesKept = [...(prerequisitesByTarget.get(target) ?? [])].flatMap(
        (prerequisite) => keptByTarget.get(prerequisite) ?? []
      )
      const kept = runInWorktreeDeleteTurn(target.id, async () => {
        // Wait inside the operation so unrelated repositories can still start.
        if (repoTail) {
          await repoTail
        }
        const descendantKept =
          prerequisitesKept.length > 0 && (await Promise.all(prerequisitesKept)).some(Boolean)
        // Recheck the queued copy; a lookup for an unstamped row can return another host's twin.
        const currentTarget = getWorktreeOnHostFromState(
          useAppStore.getState(),
          target.id,
          target.hostId
        )
        if (!currentTarget || !isConfirmedWorktree(currentTarget, target)) {
          clearWorktreeDeleteTargetState(target)
          listChanged = true
          // A replacement is still on disk, so what contains it stays; a vanished row only passes on its children's.
          return descendantKept || currentTarget !== undefined
        }
        // A remaining child lives below this target or in its lineage, so deleting it is unsafe.
        if (descendantKept) {
          shareUnreadableRefusal(
            [...(prerequisitesByTarget.get(target) ?? [])],
            currentTarget,
            startedAt
          )
          clearWorktreeDeleteTargetState(target)
          return true
        }
        const deleted = await runWorktreeDeleteWithToast(
          removalTarget(target),
          target.displayName,
          {
            ...options,
            // A normal confirmation never waives fresh dirty checks for a multi-repo task, or for changes it did not show.
            ...(currentTarget.taskFolderRoot || mayForce?.(target) === false
              ? { force: false }
              : {}),
            ...(skipArchiveFor &&
            getWorktreeHostIdentity(skipArchiveFor) === getWorktreeHostIdentity(target)
              ? { skipArchive: true }
              : {}),
            suppressPreservedBranchToast: aggregatePreservedBranches,
            ...(snapshotPruneBatch ? { snapshotPruneBatchId: snapshotPruneBatch.batchId } : {}),
            onPreservedBranch
          }
        )
        if (deleted) {
          deletedIdentities.add(getWorktreeHostIdentity(target))
        }
        return !deleted
      })
      if (hostRepo) {
        repoTailByHostRepo.set(hostRepo, kept)
      }
      keptByTarget.set(target, kept)
    }
    await Promise.all(keptByTarget.values())
  } finally {
    if (snapshotPruneBatch) {
      try {
        await snapshotPruneBatch.finish()
      } catch (error) {
        console.warn('Failed to finish workspace snapshot prune batch:', error)
      }
    }
  }
  if (listChanged) {
    showWorkspaceListChangedToast()
  }
  if (aggregatePreservedBranches && preservedBranches.length > 0) {
    const targetOrder = new Map(
      uniqueTargets.map((target, index) => [getWorktreeHostIdentity(target), index])
    )
    preservedBranches.sort(
      (left, right) =>
        (targetOrder.get(composeWorktreeHostIdentity(left.hostId, left.worktreeId)) ??
          Number.MAX_SAFE_INTEGER) -
        (targetOrder.get(composeWorktreeHostIdentity(right.hostId, right.worktreeId)) ??
          Number.MAX_SAFE_INTEGER)
    )
    // Lazy: only deletions that keep branches render this toast.
    await showLazyPreservedBranchBatchToast(deletedIdentities.size, preservedBranches)
  }
  return uniqueTargets
    .filter((target) => deletedIdentities.has(getWorktreeHostIdentity(target)))
    .map(removalTarget)
}
