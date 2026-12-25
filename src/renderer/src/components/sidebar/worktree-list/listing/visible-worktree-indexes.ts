import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { NO_UNUSED_BARE_STORES } from './unused-bare-stores'

type WorktreesByRepo = Record<string, Worktree[]>

/** Cache listable rows by host identity to preserve twins and avoid repeated lineage/cycle scans. */
const lineageAncestorIndexCache = new WeakMap<
  WorktreesByRepo,
  WeakMap<ReadonlySet<string>, Map<string, Worktree>>
>()

export function getLineageAncestorIndex(
  worktreesByRepo: WorktreesByRepo,
  unusedBareStores = NO_UNUSED_BARE_STORES
): Map<string, Worktree> {
  const byUnusedBareStores = lineageAncestorIndexCache.get(worktreesByRepo) ?? new WeakMap()
  const cached = byUnusedBareStores.get(unusedBareStores)
  if (cached) {
    return cached
  }
  const index = new Map<string, Worktree>()
  for (const worktree of getIndexedAllWorktrees(worktreesByRepo)) {
    const identity = getWorktreeHostIdentity(worktree)
    if (!worktree.isArchived && !unusedBareStores.has(identity)) {
      index.set(identity, worktree)
    }
  }
  byUnusedBareStores.set(unusedBareStores, index)
  lineageAncestorIndexCache.set(worktreesByRepo, byUnusedBareStores)
  return index
}

/** Reuse ranks while the frozen sidebar sort array retains its identity. */
const sortedWorktreeRankIndexCache = new WeakMap<readonly string[], Map<string, number>>()

export function getSortedWorktreeRankIndex(sortedIds: readonly string[]): Map<string, number> {
  const cached = sortedWorktreeRankIndexCache.get(sortedIds)
  if (cached) {
    return cached
  }
  const index = new Map<string, number>()
  for (let rank = 0; rank < sortedIds.length; rank += 1) {
    index.set(sortedIds[rank], rank)
  }
  sortedWorktreeRankIndexCache.set(sortedIds, index)
  return index
}
