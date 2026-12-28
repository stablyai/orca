import { reviewRepositoryOf } from '@/lib/source-control/review/review-owner'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'
import type { Repo } from '#shared/repository/repo-types'
import { workspaceReviewCacheKeys } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import type { PRGroupKey } from '#shared/workspace-view/workspace-pr-groups'
import type { Worktree } from '#shared/worktree/types'
import { getPRGroupKey } from '../../worktree-list/grouping/pr-group-key'
import type { SidebarThread } from '../thread-record'

type Cache = AppState['prCache']

// Unaddressed writes can be compared on the bounded PR cache instead of walking every thread.
function changedKeys(cache: Cache, before: Cache) {
  const changes = readRecordChanges(cache, before)
  if (changes?.kind === 'addressed') {
    return changes.keys
  }
  const keys = new Set<string>()
  for (const key of Object.keys(cache)) {
    if (cache[key] !== before[key]) {
      keys.add(key)
    }
  }
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(cache, key)) {
      keys.add(key)
    }
  }
  return keys
}

export function createThreadReviewSelector(
  repos: Map<string, Repo>,
  active: readonly SidebarThread[],
  current: Worktree | undefined
) {
  const worktrees = new Set(active.map((row) => row.worktree))
  if (current) {
    worktrees.add(current)
  }
  const owners = new Map<string, Worktree[]>()
  for (const worktree of worktrees) {
    const repo = reviewRepositoryOf(repos, worktree) ?? undefined
    for (const key of workspaceReviewCacheKeys(worktree, repo)) {
      const rows = owners.get(key) ?? []
      rows.push(worktree)
      owners.set(key, rows)
    }
  }
  let previous: Cache | undefined
  let groups = new Map<Worktree, PRGroupKey>()
  return (cache: Cache) => {
    if (cache === previous) {
      return groups
    }
    let affected = worktrees
    if (previous) {
      affected = new Set()
      for (const key of changedKeys(cache, previous)) {
        owners.get(key)?.forEach((row) => affected.add(row))
      }
    }
    let next = groups
    for (const worktree of affected) {
      const group = getPRGroupKey(worktree, repos, cache)
      if (group !== groups.get(worktree)) {
        if (next === groups) {
          next = new Map(groups)
        }
        next.set(worktree, group)
      }
    }
    previous = cache
    groups = next
    return groups
  }
}
