import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { canAssignWorktreeParent } from './worktree-parent-eligibility'
import {
  getCyclicProjectedWorktreeLineageIds,
  type SidebarLineageParentIdentities
} from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import {
  lineageStoreKeyOfRow,
  OWN_LINEAGE_STORE_KEY
} from '../../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { supportsFolderParent } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

type ParentCandidateArgs = {
  child: Worktree
  worktrees: readonly Worktree[]
  lineageById: Record<string, WorktreeLineage>
  worktreeMap: ReadonlyMap<string, Worktree>
  repoMap: ReadonlyMap<string, Pick<Repo, 'connectionId' | 'executionHostId'>>
  cyclicLineageIds?: ReadonlySet<string>
  /** selectSidebarLineageParentIdentities; includes pending drops and parents on other hosts. */
  parentIdentities?: SidebarLineageParentIdentities
}

function getWorktreeOwnerHostId(
  worktree: Worktree,
  repoMap: ReadonlyMap<string, Pick<Repo, 'connectionId' | 'executionHostId'>>
): string | null {
  const repo = repoMap.get(worktree.repoId)
  return repo ? getWorktreeExecutionHostId(worktree, repo) : (worktree.hostId ?? null)
}

/** Where a picked parent may live relative to the child; null when it can't be the parent. */
export type WorktreeParentPlacement = 'same-machine' | 'other-machine'

/** Classifies parent candidates for one child; the picker and drag-to-nest share it. */
export function worktreeParentPlacementFor({
  child,
  worktrees,
  lineageById,
  worktreeMap,
  repoMap,
  cyclicLineageIds: precomputedCyclicLineageIds,
  parentIdentities
}: ParentCandidateArgs): (candidate: Worktree) => WorktreeParentPlacement | null {
  const childHostId = getWorktreeOwnerHostId(child, repoMap)
  const cyclicLineageIds =
    precomputedCyclicLineageIds ?? getCyclicProjectedWorktreeLineageIds(lineageById, worktreeMap)
  const isCrossStoreParent = crossStoreParentEligibility(child, parentIdentities)
  const closesLoop = closesResolvedLoop(child, worktrees, parentIdentities)
  return (candidate) => {
    if (isWorktreeRetiredByRemoval(candidate) || closesLoop(candidate)) {
      return null
    }
    if (
      isEligibleWorktreeParent({
        child,
        candidateParent: candidate,
        lineageById,
        worktreeMap,
        repoMap,
        cyclicLineageIds,
        parentIdentities,
        childHostId
      })
    ) {
      return 'same-machine'
    }
    return isCrossStoreParent(candidate) ? 'other-machine' : null
  }
}

export function getEligibleWorktreeParents(args: ParentCandidateArgs): Worktree[] {
  const placementOf = worktreeParentPlacementFor(args)
  const sameMachine: Worktree[] = []
  const otherMachines: Worktree[] = []
  for (const candidate of args.worktrees) {
    const placement = placementOf(candidate)
    if (placement === 'same-machine') {
      sameMachine.push(candidate)
    } else if (placement === 'other-machine') {
      otherMachines.push(candidate)
    }
  }
  // The child's own machine first, so the usual parent isn't pushed below other machines' rows.
  return [...sameMachine, ...otherMachines]
}

/** A create-time parent in another Orca store; the create saves a ref to it built from verified ids. */
export function isCrossStoreCreateParent(
  childHostId: ExecutionHostId | undefined,
  candidate: Worktree
): boolean {
  const childStore = lineageStoreKeyOfRow({ id: '', hostId: childHostId })
  const store = lineageStoreKeyOfRow(candidate)
  return (
    childStore !== undefined &&
    store !== undefined &&
    store !== childStore &&
    Boolean(candidate.instanceId)
  )
}

/** Parents in another Orca store; chains may cross any number of machines. */
function crossStoreParentEligibility(
  child: Worktree,
  parentIdentities: SidebarLineageParentIdentities | undefined
): (candidate: Worktree) => boolean {
  const childStore = lineageStoreKeyOfRow(child)
  if (childStore === undefined || !child.instanceId) {
    return () => false
  }
  const currentParent = parentIdentities?.get(getWorktreeHostIdentity(child))
  return (candidate) => {
    const store = lineageStoreKeyOfRow(candidate)
    return (
      store !== undefined &&
      store !== childStore &&
      !candidate.isArchived &&
      !isWorktreeRetiredByRemoval(candidate) &&
      Boolean(candidate.instanceId) &&
      getWorktreeHostIdentity(candidate) !== currentParent
    )
  }
}

const rowsByIdentityCache = new WeakMap<readonly Worktree[], Map<string, Worktree>>()

export function getCachedRowsByIdentity(
  worktrees: readonly Worktree[]
): ReadonlyMap<string, Worktree> {
  let cached = rowsByIdentityCache.get(worktrees)
  if (!cached) {
    cached = new Map<string, Worktree>()
    for (const row of worktrees) {
      cached.set(getWorktreeHostIdentity(row), row)
    }
    rowsByIdentityCache.set(worktrees, cached)
  }
  return cached
}

/** A candidate already nested under the child in the resolved parent map would close a loop. */
function closesResolvedLoop(
  child: Worktree,
  worktrees: readonly Worktree[],
  parentIdentities: SidebarLineageParentIdentities | undefined
): (candidate: Worktree) => boolean {
  if (!parentIdentities) {
    return () => false
  }
  const childIdentity = getWorktreeHostIdentity(child)
  const rowsByIdentity = getCachedRowsByIdentity(worktrees)
  return (candidate) => {
    const seen = new Set<string>()
    let identity: string | undefined = getWorktreeHostIdentity(candidate)
    while (identity !== undefined && !seen.has(identity)) {
      if (identity === childIdentity) {
        return true
      }
      seen.add(identity)
      const parentIdentity = parentIdentities.get(identity)
      identity =
        parentIdentity !== undefined && rowsByIdentity.has(parentIdentity)
          ? parentIdentity
          : undefined
    }
    return false
  }
}

export function isEligibleWorktreeParent({
  child,
  candidateParent,
  lineageById,
  worktreeMap,
  repoMap,
  cyclicLineageIds,
  parentIdentities,
  childHostId = getWorktreeOwnerHostId(child, repoMap)
}: Omit<ParentCandidateArgs, 'worktrees'> & {
  candidateParent: Worktree
  childHostId?: string | null
}): boolean {
  return (
    childHostId !== null &&
    getWorktreeOwnerHostId(candidateParent, repoMap) === childHostId &&
    !candidateParent.isArchived &&
    !isWorktreeRetiredByRemoval(candidateParent) &&
    canAssignWorktreeParent({
      child,
      candidateParent,
      lineageById,
      worktreeMap,
      parentIdentities,
      cyclicLineageIds
    })
  )
}

/** Multi-repo folder workspaces a worktree may nest under; a folder is only ever a parent. Same-store
 * folders need a host that accepts folder parents; another store's folder takes a cross-store ref. */
export function getEligibleFolderParents(args: {
  child: Worktree
  folderRows: readonly Worktree[]
  currentParentWorkspaceKey: string | undefined
  storeAcceptsFolderParent: (storeKey: string) => boolean
}): Worktree[] {
  const childStore = lineageStoreKeyOfRow(args.child)
  if (childStore === undefined || !args.child.instanceId) {
    return []
  }
  return args.folderRows.filter((folder) => {
    const store = lineageStoreKeyOfRow(folder)
    return (
      store !== undefined &&
      !folder.isArchived &&
      folder.id !== args.currentParentWorkspaceKey &&
      (store !== childStore || args.storeAcceptsFolderParent(childStore))
    )
  })
}

/** This desktop's own store accepts folder parents; a paired server must advertise it. */
export function storeAcceptsFolderParentIn(
  statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
): (storeKey: string) => boolean {
  return (storeKey) =>
    storeKey === OWN_LINEAGE_STORE_KEY ||
    supportsFolderParent(
      lastVerifiedRuntimeStatus(statusByEnvironmentId.get(storeKey))?.capabilities
    )
}
