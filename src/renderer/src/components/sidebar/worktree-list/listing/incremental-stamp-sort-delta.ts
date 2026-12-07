import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type WorktreesByRepo = Record<string, Worktree[]>
export type RepoDisplayNameMap = Map<string, Pick<Repo, 'displayName'>>

export function haveSameRepoDisplayNames(
  prev: RepoDisplayNameMap,
  next: RepoDisplayNameMap
): boolean {
  if (prev === next) {
    return true
  }
  if (prev.size !== next.size) {
    return false
  }
  for (const [repoId, nextRepo] of next) {
    if (prev.get(repoId)?.displayName !== nextRepo.displayName) {
      return false
    }
  }
  return true
}

/** Keep incremental merges well below O(N log N); larger batches fall back to a full sort. */
export const MAX_INCREMENTAL_DELTA = 32

export type SortDelta = {
  updated: { identity: string; worktree: Worktree }[]
  added: { identity: string; worktree: Worktree }[]
  removed: string[]
  archivedAdded: string[]
  archivedRemoved: string[]
  nextRepoKeyCount: number
}

export type SortDeltaResult =
  | { kind: 'no-change'; nextRepoKeyCount: number }
  | { kind: 'fallback' }
  | ({ kind: 'delta' } & SortDelta)

export function countRepoStats(worktreesByRepo: WorktreesByRepo): {
  rawCount: number
  repoKeyCount: number
} {
  let rawCount = 0
  let repoKeyCount = 0
  for (const repoId in worktreesByRepo) {
    if (!Object.hasOwn(worktreesByRepo, repoId)) {
      continue
    }
    repoKeyCount += 1
    rawCount += worktreesByRepo[repoId].length
  }
  return { rawCount, repoKeyCount }
}

export function haveSameStampSortKeys(a: Worktree, b: Worktree, sortBy: SortBy): boolean {
  if (
    a.isArchived !== b.isArchived ||
    a.id !== b.id ||
    a.hostId !== b.hostId ||
    a.repoId !== b.repoId ||
    a.displayName !== b.displayName ||
    a.path !== b.path
  ) {
    return false
  }
  switch (sortBy) {
    case 'name':
    case 'repo':
      return true
    case 'recent':
      return Object.is(a.lastActivityAt, b.lastActivityAt)
    case 'smart':
      return (
        a.smartTier === b.smartTier &&
        Object.is(a.smartAt, b.smartAt) &&
        a.isUnread === b.isUnread &&
        Object.is(a.lastActivityAt, b.lastActivityAt)
      )
    case 'manual':
      return Object.is(a.manualOrder, b.manualOrder) && Object.is(a.sortOrder, b.sortOrder)
  }
}

function recordTransition(
  delta: SortDelta,
  identity: string,
  prevW: Worktree,
  nextW: Worktree
): void {
  if (prevW.isArchived && !nextW.isArchived) {
    delta.archivedRemoved.push(identity)
    delta.added.push({ identity, worktree: nextW })
  } else if (!prevW.isArchived && nextW.isArchived) {
    delta.removed.push(identity)
    delta.archivedAdded.push(identity)
  } else if (!prevW.isArchived && !nextW.isArchived) {
    delta.updated.push({ identity, worktree: nextW })
  }
}

function isDeltaEmpty(delta: SortDelta): boolean {
  return (
    delta.updated.length === 0 &&
    delta.added.length === 0 &&
    delta.removed.length === 0 &&
    delta.archivedAdded.length === 0 &&
    delta.archivedRemoved.length === 0
  )
}

function exceedsDeltaLimit(delta: SortDelta): boolean {
  return delta.updated.length + delta.added.length + delta.removed.length > MAX_INCREMENTAL_DELTA
}

function tryCollectPositionalDelta(
  prevByRepo: WorktreesByRepo,
  nextByRepo: WorktreesByRepo,
  changedRepoIds: readonly string[],
  sortBy: SortBy,
  nextRepoKeyCount: number
): SortDeltaResult | 'not-positional' {
  for (let r = 0; r < changedRepoIds.length; r += 1) {
    const repoId = changedRepoIds[r]
    const prevList = prevByRepo[repoId]
    const nextList = nextByRepo[repoId]
    if (!prevList || prevList.length !== nextList.length) {
      return 'not-positional'
    }
  }

  const delta: SortDelta = {
    updated: [],
    added: [],
    removed: [],
    archivedAdded: [],
    archivedRemoved: [],
    nextRepoKeyCount
  }

  for (let r = 0; r < changedRepoIds.length; r += 1) {
    const repoId = changedRepoIds[r]
    const prevList = prevByRepo[repoId]
    const nextList = nextByRepo[repoId]
    for (let i = 0; i < nextList.length; i += 1) {
      const prevW = prevList[i]
      const nextW = nextList[i]
      if (prevW === nextW) {
        continue
      }
      if (prevW.id !== nextW.id || prevW.hostId !== nextW.hostId) {
        return 'not-positional'
      }
      if (haveSameStampSortKeys(prevW, nextW, sortBy)) {
        continue
      }
      recordTransition(delta, getWorktreeHostIdentity(nextW), prevW, nextW)
      if (exceedsDeltaLimit(delta)) {
        return { kind: 'fallback' }
      }
    }
  }
  return isDeltaEmpty(delta) ? { kind: 'no-change', nextRepoKeyCount } : { kind: 'delta', ...delta }
}

function indexRepoBuckets(
  byRepo: WorktreesByRepo,
  repoIds: readonly string[],
  target: Map<string, Worktree>
): boolean {
  for (let r = 0; r < repoIds.length; r += 1) {
    const list = byRepo[repoIds[r]]
    if (!list) {
      continue
    }
    for (let i = 0; i < list.length; i += 1) {
      const worktree = list[i]
      const identity = getWorktreeHostIdentity(worktree)
      if (target.has(identity)) {
        return false
      }
      target.set(identity, worktree)
    }
  }
  return true
}

export function collectSortDelta(
  prev: {
    readonly worktreesByRepo: WorktreesByRepo
    readonly sortBy: SortBy
    readonly sortedIds: readonly string[]
    readonly archivedIdentities: ReadonlySet<string>
    readonly repoKeyCount: number
  },
  nextByRepo: WorktreesByRepo
): SortDeltaResult {
  const prevByRepo = prev.worktreesByRepo
  const changedRepoIds: string[] = []
  let nextRepoKeyCount = 0
  let matchedPrevKeys = 0

  for (const repoId in nextByRepo) {
    if (!Object.hasOwn(nextByRepo, repoId)) {
      continue
    }
    nextRepoKeyCount += 1
    if (Object.hasOwn(prevByRepo, repoId)) {
      matchedPrevKeys += 1
      if (prevByRepo[repoId] !== nextByRepo[repoId]) {
        changedRepoIds.push(repoId)
      }
    } else {
      changedRepoIds.push(repoId)
    }
  }

  const removedRepoIds: string[] = []
  if (matchedPrevKeys < prev.repoKeyCount) {
    for (const repoId in prevByRepo) {
      if (Object.hasOwn(prevByRepo, repoId) && !Object.hasOwn(nextByRepo, repoId)) {
        removedRepoIds.push(repoId)
      }
    }
  }

  if (changedRepoIds.length === 0 && removedRepoIds.length === 0) {
    return { kind: 'no-change', nextRepoKeyCount }
  }

  if (removedRepoIds.length === 0) {
    const positional = tryCollectPositionalDelta(
      prevByRepo,
      nextByRepo,
      changedRepoIds,
      prev.sortBy,
      nextRepoKeyCount
    )
    if (positional !== 'not-positional') {
      return positional
    }
  }

  const prevChanged = new Map<string, Worktree>()
  if (
    !indexRepoBuckets(prevByRepo, changedRepoIds, prevChanged) ||
    !indexRepoBuckets(prevByRepo, removedRepoIds, prevChanged)
  ) {
    return { kind: 'fallback' }
  }
  const nextChanged = new Map<string, Worktree>()
  if (!indexRepoBuckets(nextByRepo, changedRepoIds, nextChanged)) {
    return { kind: 'fallback' }
  }

  const delta: SortDelta = {
    updated: [],
    added: [],
    removed: [],
    archivedAdded: [],
    archivedRemoved: [],
    nextRepoKeyCount
  }

  for (const [identity, nextW] of nextChanged) {
    const prevW = prevChanged.get(identity)
    if (!prevW) {
      // Guard against cross-repo duplicate identities colliding with an untouched repo.
      if (prev.archivedIdentities.has(identity) || prev.sortedIds.includes(identity)) {
        return { kind: 'fallback' }
      }
      if (nextW.isArchived) {
        delta.archivedAdded.push(identity)
      } else {
        delta.added.push({ identity, worktree: nextW })
      }
    } else if (prevW !== nextW && !haveSameStampSortKeys(prevW, nextW, prev.sortBy)) {
      recordTransition(delta, identity, prevW, nextW)
    }
    if (exceedsDeltaLimit(delta)) {
      return { kind: 'fallback' }
    }
  }

  for (const [identity, prevW] of prevChanged) {
    if (!nextChanged.has(identity)) {
      if (prevW.isArchived) {
        delta.archivedRemoved.push(identity)
      } else {
        delta.removed.push(identity)
      }
      if (exceedsDeltaLimit(delta)) {
        return { kind: 'fallback' }
      }
    }
  }

  return isDeltaEmpty(delta) ? { kind: 'no-change', nextRepoKeyCount } : { kind: 'delta', ...delta }
}
