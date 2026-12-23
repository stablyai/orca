import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getWorktreeSortLabel } from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import {
  compareRecentStamps,
  compareSmartStamps,
  recentStamp
} from '../../../../../../shared/sidebar-list/sorting/stamp-order'
import {
  buildWorkspaceRowComparator,
  type WorkspaceSortBy as SortBy
} from '../../../../../../shared/workspace-view/workspace-row-sort'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  collectSortDelta,
  countRepoStats,
  haveSameRepoDisplayNames,
  type RepoDisplayNameMap,
  type WorktreesByRepo
} from './incremental-stamp-sort-delta'

const MIN_LIST_SIZE_FOR_BATCH_MERGE = 64
const EMPTY_ARCHIVED_SET: ReadonlySet<string> = new Set()

export type IncrementalStampSortState = {
  readonly rowsByRepo: WorktreesByRepo
  readonly sortBy: SortBy
  readonly repoMap: RepoDisplayNameMap
  readonly sortedWorktrees: Worktree[]
  readonly sortedIds: string[]
  readonly archivedIdentities: ReadonlySet<string>
  readonly repoKeyCount: number
  readonly hasSameHostDuplicates: boolean
}

function buildStampSortComparator(
  sortBy: SortBy,
  repoMap: RepoDisplayNameMap
): (a: Worktree, b: Worktree) => number {
  let lazyLabels: Map<Worktree, string> | undefined
  const label = (worktree: Worktree): string => {
    let cached = lazyLabels?.get(worktree)
    if (cached === undefined) {
      cached = getWorktreeSortLabel(worktree)
      ;(lazyLabels ??= new Map()).set(worktree, cached)
    }
    return cached
  }
  return buildWorkspaceRowComparator<Worktree>(sortBy, {
    label,
    identity: getWorktreeHostIdentity,
    repoLabel: (worktree) => repoMap.get(worktree.repoId)?.displayName ?? '',
    manualRank: (worktree) => worktree.manualOrder ?? worktree.sortOrder,
    recentActivity: recentStamp,
    compareRecent: compareRecentStamps,
    compareSmart: compareSmartStamps
  })
}

function binarySearchRange(
  sorted: readonly Worktree[],
  target: Worktree,
  lowStart: number,
  highEnd: number,
  cmp: (a: Worktree, b: Worktree) => number
): number {
  let low = lowStart
  let high = highEnd
  while (low < high) {
    const mid = (low + high) >>> 1
    if (cmp(sorted[mid], target) < 0) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low
}

function fullStampSort(
  worktreesByRepo: WorktreesByRepo,
  sortBy: SortBy,
  repoMap: RepoDisplayNameMap
): IncrementalStampSortState {
  const indexedAll = getIndexedAllWorktrees(worktreesByRepo)
  const { rawCount, repoKeyCount } = countRepoStats(worktreesByRepo)
  const sortedWorktrees: Worktree[] = []
  let archivedIdentities: Set<string> | null = null
  for (let i = 0; i < indexedAll.length; i += 1) {
    const worktree = indexedAll[i]
    if (worktree.isArchived) {
      ;(archivedIdentities ??= new Set()).add(getWorktreeHostIdentity(worktree))
    } else {
      sortedWorktrees.push(worktree)
    }
  }
  sortedWorktrees.sort(buildStampSortComparator(sortBy, repoMap))
  return {
    rowsByRepo: worktreesByRepo,
    sortBy,
    repoMap,
    sortedWorktrees,
    sortedIds: sortedWorktrees.map(getWorktreeHostIdentity),
    archivedIdentities: archivedIdentities ?? EMPTY_ARCHIVED_SET,
    repoKeyCount,
    hasSameHostDuplicates: rawCount !== indexedAll.length
  }
}

function updateArchivedIdentities(
  prev: ReadonlySet<string>,
  added: readonly string[],
  removed: readonly string[]
): ReadonlySet<string> {
  if (added.length === 0 && removed.length === 0) {
    return prev
  }
  const next = new Set(prev)
  for (const id of removed) {
    next.delete(id)
  }
  for (const id of added) {
    next.add(id)
  }
  return next.size === 0 ? EMPTY_ARCHIVED_SET : next
}

function relocateSingleWorktree(
  prev: IncrementalStampSortState,
  identity: string,
  nextW: Worktree,
  cmp: (a: Worktree, b: Worktree) => number
): { sortedWorktrees: Worktree[]; sortedIds: string[] } | null {
  const oldIndex = prev.sortedIds.indexOf(identity)
  if (oldIndex === -1) {
    return null
  }
  const count = prev.sortedWorktrees.length
  const movesEarlier = oldIndex > 0 && cmp(prev.sortedWorktrees[oldIndex - 1], nextW) > 0
  const movesLater =
    !movesEarlier && oldIndex + 1 < count && cmp(nextW, prev.sortedWorktrees[oldIndex + 1]) > 0

  if (!movesEarlier && !movesLater) {
    // Rank unchanged: keep exact sortedIds reference while refreshing the sort-key worktree reference.
    const sortedWorktrees = prev.sortedWorktrees.slice()
    sortedWorktrees[oldIndex] = nextW
    return { sortedWorktrees, sortedIds: prev.sortedIds }
  }

  const sortedWorktrees = prev.sortedWorktrees.slice()
  const sortedIds = prev.sortedIds.slice()
  const insertAt = movesEarlier
    ? binarySearchRange(prev.sortedWorktrees, nextW, 0, oldIndex, cmp)
    : binarySearchRange(prev.sortedWorktrees, nextW, oldIndex + 1, count, cmp) - 1
  if (insertAt < oldIndex) {
    for (let i = oldIndex; i > insertAt; i -= 1) {
      sortedWorktrees[i] = sortedWorktrees[i - 1]
      sortedIds[i] = sortedIds[i - 1]
    }
  } else {
    for (let i = oldIndex; i < insertAt; i += 1) {
      sortedWorktrees[i] = sortedWorktrees[i + 1]
      sortedIds[i] = sortedIds[i + 1]
    }
  }
  sortedWorktrees[insertAt] = nextW
  sortedIds[insertAt] = identity
  return { sortedWorktrees, sortedIds }
}

export function createIncrementalStampSortTracker() {
  let committed: IncrementalStampSortState | null = null
  return {
    advance: (worktreesByRepo: WorktreesByRepo, sortBy: SortBy, repoMap: RepoDisplayNameMap) =>
      advanceIncrementalStampSort(committed, worktreesByRepo, sortBy, repoMap),
    commit: (state: IncrementalStampSortState): void => {
      committed = state
    }
  }
}
export function advanceIncrementalStampSort(
  prev: IncrementalStampSortState | null,
  worktreesByRepo: WorktreesByRepo,
  sortBy: SortBy,
  repoMap: RepoDisplayNameMap
): IncrementalStampSortState {
  if (
    !prev ||
    prev.sortBy !== sortBy ||
    prev.hasSameHostDuplicates ||
    (sortBy === 'repo' && !haveSameRepoDisplayNames(prev.repoMap, repoMap))
  ) {
    return fullStampSort(worktreesByRepo, sortBy, repoMap)
  }

  if (prev.rowsByRepo === worktreesByRepo) {
    return prev.repoMap === repoMap ? prev : { ...prev, repoMap }
  }

  const delta = collectSortDelta(prev, worktreesByRepo)
  if (delta.kind === 'no-change') {
    return { ...prev, rowsByRepo: worktreesByRepo, repoMap, repoKeyCount: delta.nextRepoKeyCount }
  }
  if (delta.kind === 'fallback') {
    return fullStampSort(worktreesByRepo, sortBy, repoMap)
  }

  const nextArchivedIdentities = updateArchivedIdentities(
    prev.archivedIdentities,
    delta.archivedAdded,
    delta.archivedRemoved
  )

  const totalLiveChanges = delta.updated.length + delta.added.length + delta.removed.length
  if (totalLiveChanges === 0) {
    return {
      ...prev,
      rowsByRepo: worktreesByRepo,
      repoMap,
      archivedIdentities: nextArchivedIdentities,
      repoKeyCount: delta.nextRepoKeyCount
    }
  }

  if (delta.updated.length === 1 && delta.added.length === 0 && delta.removed.length === 0) {
    const relocated = relocateSingleWorktree(
      prev,
      delta.updated[0].identity,
      delta.updated[0].worktree,
      buildStampSortComparator(sortBy, repoMap)
    )
    if (!relocated) {
      return fullStampSort(worktreesByRepo, sortBy, repoMap)
    }
    return {
      ...prev,
      rowsByRepo: worktreesByRepo,
      repoMap,
      sortedWorktrees: relocated.sortedWorktrees,
      sortedIds: relocated.sortedIds,
      archivedIdentities: nextArchivedIdentities,
      repoKeyCount: delta.nextRepoKeyCount
    }
  }

  if (prev.sortedWorktrees.length < MIN_LIST_SIZE_FOR_BATCH_MERGE) {
    return fullStampSort(worktreesByRepo, sortBy, repoMap)
  }

  const removeSet = new Set<string>(delta.removed)
  for (let i = 0; i < delta.updated.length; i += 1) {
    removeSet.add(delta.updated[i].identity)
  }

  const baseWorktrees: Worktree[] = []
  const baseIds: string[] = []
  for (let i = 0; i < prev.sortedWorktrees.length; i += 1) {
    const id = prev.sortedIds[i]
    if (!removeSet.has(id)) {
      baseWorktrees.push(prev.sortedWorktrees[i])
      baseIds.push(id)
    }
  }

  const toInsert = [...delta.updated, ...delta.added]
  if (toInsert.length === 0) {
    return {
      ...prev,
      rowsByRepo: worktreesByRepo,
      repoMap,
      sortedWorktrees: baseWorktrees,
      sortedIds: baseIds,
      archivedIdentities: nextArchivedIdentities,
      repoKeyCount: delta.nextRepoKeyCount
    }
  }

  const cmp = buildStampSortComparator(sortBy, repoMap)
  if (toInsert.length > 1) {
    toInsert.sort((a, b) => cmp(a.worktree, b.worktree))
  }

  const nextSortedWorktrees: Worktree[] = []
  const nextSortedIds: string[] = []
  let baseCursor = 0
  for (const item of toInsert) {
    const pos = binarySearchRange(
      baseWorktrees,
      item.worktree,
      baseCursor,
      baseWorktrees.length,
      cmp
    )
    while (baseCursor < pos) {
      nextSortedWorktrees.push(baseWorktrees[baseCursor])
      nextSortedIds.push(baseIds[baseCursor])
      baseCursor += 1
    }
    nextSortedWorktrees.push(item.worktree)
    nextSortedIds.push(item.identity)
  }
  while (baseCursor < baseWorktrees.length) {
    nextSortedWorktrees.push(baseWorktrees[baseCursor])
    nextSortedIds.push(baseIds[baseCursor])
    baseCursor += 1
  }
  return {
    ...prev,
    rowsByRepo: worktreesByRepo,
    repoMap,
    sortedWorktrees: nextSortedWorktrees,
    sortedIds: nextSortedIds,
    archivedIdentities: nextArchivedIdentities,
    repoKeyCount: delta.nextRepoKeyCount
  }
}
