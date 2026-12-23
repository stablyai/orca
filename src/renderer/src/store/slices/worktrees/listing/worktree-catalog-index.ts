import { linkOf, type Keyed } from '../../../record-transitions/keyed-record-transitions'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AppState } from '../../../types'

type WorktreeSnapshot = {
  allWorktrees: Worktree[]
  worktreeMap: Map<string, Worktree>
  duplicatesById: Map<string, Worktree[]> | null
  singleArrayById: Map<string, Worktree[]> | null
}

const EMPTY_WORKTREES: Worktree[] = []

// Why: Zustand reruns selectors on every write, so identity projections need
// cross-render caching without pinning replaced store snapshots in memory.
const worktreeSnapshotCache = new WeakMap<AppState['worktreesByRepo'], WorktreeSnapshot>()

function replaceAllWorktreesEntry(
  allWorktrees: Worktree[],
  previous: Worktree,
  next: Worktree
): void {
  const index = allWorktrees.indexOf(previous)
  if (index !== -1) {
    allWorktrees[index] = next
  }
}

function getWorktreeSnapshot(worktreesByRepo: AppState['worktreesByRepo']): WorktreeSnapshot {
  const cachedSnapshot = worktreeSnapshotCache.get(worktreesByRepo)
  if (cachedSnapshot) {
    return cachedSnapshot
  }

  // Deduplicate same-host create/fetch races in place (last wins) while retaining cross-host collisions (STA-4343).
  const allWorktrees: Worktree[] = []
  const worktreeMap = new Map<string, Worktree>()
  let duplicatesById: Map<string, Worktree[]> | null = null
  for (const repoId in worktreesByRepo) {
    if (!Object.hasOwn(worktreesByRepo, repoId)) {
      continue
    }
    for (const worktree of worktreesByRepo[repoId]) {
      const worktreeId = worktree.id
      const existing = worktreeMap.get(worktreeId)
      if (existing === undefined) {
        worktreeMap.set(worktreeId, worktree)
        allWorktrees.push(worktree)
        continue
      }
      const duplicateRows = duplicatesById?.get(worktreeId)
      if (!duplicateRows) {
        if ((existing.hostId ?? '') === (worktree.hostId ?? '')) {
          worktreeMap.set(worktreeId, worktree)
          replaceAllWorktreesEntry(allWorktrees, existing, worktree)
        } else {
          duplicatesById ??= new Map()
          duplicatesById.set(worktreeId, [existing, worktree])
          allWorktrees.push(worktree)
        }
        continue
      }
      const rawHost = worktree.hostId ?? ''
      let matchedIndex = -1
      for (let index = 0; index < duplicateRows.length; index++) {
        if ((duplicateRows[index].hostId ?? '') === rawHost) {
          matchedIndex = index
          break
        }
      }
      if (matchedIndex !== -1) {
        const previous = duplicateRows[matchedIndex]
        duplicateRows[matchedIndex] = worktree
        if (matchedIndex === 0) {
          worktreeMap.set(worktreeId, worktree)
        }
        replaceAllWorktreesEntry(allWorktrees, previous, worktree)
      } else {
        duplicateRows.push(worktree)
        allWorktrees.push(worktree)
      }
    }
  }
  const snapshot: WorktreeSnapshot = {
    allWorktrees,
    worktreeMap,
    duplicatesById,
    singleArrayById: null
  }
  worktreeSnapshotCache.set(worktreesByRepo, snapshot)
  return snapshot
}

export function getIndexedAllWorktrees(worktreesByRepo: AppState['worktreesByRepo']): Worktree[] {
  return getWorktreeSnapshot(worktreesByRepo).allWorktrees
}

/** Legacy bare-ID view cannot prove ownership amid collisions; destructive paths need explicit WorktreeRemovalTarget hosts and getIndexedWorktreesById. */
export function getIndexedWorktreeMap(
  worktreesByRepo: AppState['worktreesByRepo']
): Map<string, Worktree> {
  return getWorktreeSnapshot(worktreesByRepo).worktreeMap
}

/** Every host's row for one id, in `worktreesByRepo` order. */
export function getIndexedWorktreesById(
  worktreesByRepo: AppState['worktreesByRepo'],
  worktreeId: string
): Worktree[] {
  const snapshot = getWorktreeSnapshot(worktreesByRepo)
  const duplicates = snapshot.duplicatesById?.get(worktreeId)
  if (duplicates) {
    return duplicates
  }
  const single = snapshot.worktreeMap.get(worktreeId)
  if (!single) {
    return EMPTY_WORKTREES
  }
  snapshot.singleArrayById ??= new Map()
  let cached = snapshot.singleArrayById.get(worktreeId)
  if (!cached) {
    cached = [single]
    snapshot.singleArrayById.set(worktreeId, cached)
  }
  return cached
}

export function getIndexedWorktreeById(
  worktreesByRepo: AppState['worktreesByRepo'],
  worktreeId: string
): Worktree | undefined {
  return getWorktreeSnapshot(worktreesByRepo).worktreeMap.get(worktreeId)
}

type Buckets = AppState['worktreesByRepo']
const hasAnyWorktreesCache = new WeakMap<Keyed, boolean>()
let lastPopulatedRepo: string | undefined

function hasRows(buckets: Buckets, id: string): boolean {
  return Object.hasOwn(buckets, id) && buckets[id].length > 0
}

function findPopulatedRepo(buckets: Buckets): string | undefined {
  // A hint across snapshots is safe only after checking the current record.
  if (lastPopulatedRepo !== undefined && hasRows(buckets, lastPopulatedRepo)) {
    return lastPopulatedRepo
  }

  const link = linkOf(buckets)
  if (link && 'previous' in link) {
    const previous = link.previous.deref()
    if (previous && hasAnyWorktreesCache.get(previous) === false) {
      return link.keys.find((id) => hasRows(buckets, id))
    }
  }

  for (const id in buckets) {
    if (hasRows(buckets, id)) {
      return id
    }
  }
  return undefined
}

export function getCachedHasAnyWorktrees(buckets: Buckets): boolean {
  const cached = hasAnyWorktreesCache.get(buckets)
  if (cached !== undefined) {
    return cached
  }
  lastPopulatedRepo = findPopulatedRepo(buckets)
  const populated = lastPopulatedRepo !== undefined
  hasAnyWorktreesCache.set(buckets, populated)
  return populated
}
