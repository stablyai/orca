import { describe, expect, it } from 'vitest'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { sortWorktreesByStamps } from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  advanceIncrementalStampSort,
  type IncrementalStampSortState
} from './incremental-stamp-sort'
import type { WorktreesByRepo } from './incremental-stamp-sort-delta'

function makeRepo(id: string, displayName: string): Repo {
  return { id, path: `/repos/${id}`, displayName, badgeColor: '#000', addedAt: 0 }
}

function makeWorktree(overrides: Partial<Worktree> & Pick<Worktree, 'id' | 'repoId'>): Worktree {
  return {
    path: `/repos/${overrides.repoId}/${overrides.id}`,
    head: 'abc1234',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function fullExpectedIds(
  worktreesByRepo: WorktreesByRepo,
  sortBy: SortBy,
  repoMap: Map<string, Repo>
): string[] {
  const nonArchived = getIndexedAllWorktrees(worktreesByRepo).filter((w) => !w.isArchived)
  return sortWorktreesByStamps(nonArchived, sortBy, repoMap).map(getWorktreeHostIdentity)
}

describe('advanceIncrementalStampSort', () => {
  it('reuses sortedIds reference on non-sort updates and rank-preserving activity bumps', () => {
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const w1 = makeWorktree({ id: 'w1', repoId: 'r1', displayName: 'Alpha', lastActivityAt: 200 })
    const w2 = makeWorktree({ id: 'w2', repoId: 'r1', displayName: 'Beta', lastActivityAt: 100 })
    const initial = advanceIncrementalStampSort(null, { r1: [w1, w2] }, 'recent', repoMap)
    expect(initial.sortedIds).toEqual(['|w1', '|w2'])

    const w2Comment = { ...w2, comment: 'updated', branch: 'refs/heads/other' }
    const afterComment = advanceIncrementalStampSort(
      initial,
      { r1: [w1, w2Comment] },
      'recent',
      repoMap
    )
    expect(afterComment.sortedIds).toBe(initial.sortedIds)

    const w1Bumped = { ...w1, lastActivityAt: 500 }
    const afterTopBump = advanceIncrementalStampSort(
      afterComment,
      { r1: [w1Bumped, w2Comment] },
      'recent',
      repoMap
    )
    expect(afterTopBump.sortedIds).toBe(initial.sortedIds)

    const w2Overtake = { ...w2Comment, lastActivityAt: 900 }
    const afterOvertake = advanceIncrementalStampSort(
      afterTopBump,
      { r1: [w1Bumped, w2Overtake] },
      'recent',
      repoMap
    )
    expect(afterOvertake.sortedIds).toEqual(['|w2', '|w1'])
    expect(afterTopBump.sortedIds).toEqual(['|w1', '|w2'])
  })

  it('tracks repoKeyCount across empty-repo additions so subsequent repo removal drops its rows', () => {
    const repoMap = new Map([
      ['A', makeRepo('A', 'Alpha')],
      ['B', makeRepo('B', 'Beta')]
    ])
    const a1 = makeWorktree({ id: 'a1', repoId: 'A', lastActivityAt: 100 })
    const s0 = advanceIncrementalStampSort(null, { A: [a1] }, 'recent', repoMap)
    expect(s0.sortedIds).toEqual(['|a1'])

    const s1 = advanceIncrementalStampSort(s0, { A: [a1], B: [] }, 'recent', repoMap)
    expect(s1.sortedIds).toBe(s0.sortedIds)
    expect(s1.repoKeyCount).toBe(2)

    const s2 = advanceIncrementalStampSort(s1, { B: [] }, 'recent', repoMap)
    expect(s2.sortedIds).toEqual([])
  })

  it('handles smart tiers, archive flips, cross-host twins, repo rename, and duplicate fallback', () => {
    const r1 = makeRepo('r1', 'Alpha')
    const r2 = makeRepo('r2', 'Zeta')
    const repoMap = new Map([
      ['r1', r1],
      ['r2', r2]
    ])
    const localTwin = makeWorktree({
      id: 'shared',
      repoId: 'r1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      displayName: 'Shared',
      lastActivityAt: 100
    })
    const remoteTwin = makeWorktree({
      id: 'shared',
      repoId: 'r1',
      hostId: 'ssh:box',
      displayName: 'Shared',
      lastActivityAt: 200
    })
    const w2 = makeWorktree({
      id: 'w2',
      repoId: 'r2',
      hostId: LOCAL_EXECUTION_HOST_ID,
      displayName: 'Two',
      lastActivityAt: 50
    })

    const s0 = advanceIncrementalStampSort(
      null,
      { r1: [localTwin, remoteTwin], r2: [w2] },
      'smart',
      repoMap
    )
    expect(s0.sortedIds).toEqual(['ssh:box|shared', 'local|shared', 'local|w2'])

    const w2NeedsYou: Worktree = { ...w2, smartTier: 'needs-you', smartAt: 300 }
    const s1 = advanceIncrementalStampSort(
      s0,
      { r1: [localTwin, remoteTwin], r2: [w2NeedsYou] },
      'smart',
      repoMap
    )
    expect(s1.sortedIds).toEqual(['local|w2', 'ssh:box|shared', 'local|shared'])

    const s2 = advanceIncrementalStampSort(
      s1,
      { r1: [localTwin, { ...remoteTwin, isArchived: true }], r2: [w2NeedsYou] },
      'smart',
      repoMap
    )
    expect(s2.sortedIds).toEqual(['local|w2', 'local|shared'])

    // Same-host duplicate falls back to last-wins deduplication.
    const dupLocal = { ...localTwin, smartTier: 'needs-you' as const, smartAt: 999 }
    const s3 = advanceIncrementalStampSort(
      s2,
      { r1: [localTwin, remoteTwin, dupLocal], r2: [w2NeedsYou] },
      'smart',
      repoMap
    )
    expect(s3.sortedIds).toEqual(['local|shared', 'local|w2', 'ssh:box|shared'])

    // Repo sort reuses order when displayName is unchanged, and re-sorts on repo rename.
    const byRepo0 = advanceIncrementalStampSort(
      null,
      { r1: [localTwin], r2: [w2] },
      'repo',
      repoMap
    )
    expect(byRepo0.sortedIds).toEqual(['local|shared', 'local|w2'])
    const sameNamesMap = new Map([
      ['r1', { ...r1, badgeColor: '#fff' }],
      ['r2', r2]
    ])
    const byRepo1 = advanceIncrementalStampSort(
      byRepo0,
      byRepo0.worktreesByRepo,
      'repo',
      sameNamesMap
    )
    expect(byRepo1.sortedIds).toBe(byRepo0.sortedIds)
    const renamedMap = new Map([
      ['r1', { ...r1, displayName: 'ZzTop' }],
      ['r2', r2]
    ])
    const byRepo2 = advanceIncrementalStampSort(
      byRepo1,
      byRepo1.worktreesByRepo,
      'repo',
      renamedMap
    )
    expect(byRepo2.sortedIds).toEqual(['local|w2', 'local|shared'])
  })

  it('matches full stamp sort across batch merges, delta fallback, purity, and all sort modes', () => {
    const repoMap = new Map([
      ['r1', makeRepo('r1', 'Alpha')],
      ['r2', makeRepo('r2', 'Beta')]
    ])
    const modes: SortBy[] = ['recent', 'smart', 'name', 'repo', 'manual']
    for (const sortBy of modes) {
      const r1Rows = Array.from({ length: 70 }, (_, i) =>
        makeWorktree({
          id: `a${i}`,
          repoId: 'r1',
          displayName: `Item ${i}`,
          lastActivityAt: i * 10,
          manualOrder: i % 3 === 0 ? i : undefined,
          sortOrder: 100 - i
        })
      )
      const r2Rows = Array.from({ length: 15 }, (_, i) =>
        makeWorktree({
          id: `b${i}`,
          repoId: 'r2',
          displayName: `Other ${i}`,
          lastActivityAt: i * 25,
          sortOrder: i
        })
      )

      let byRepo: WorktreesByRepo = { r1: r1Rows, r2: r2Rows }
      let state: IncrementalStampSortState = advanceIncrementalStampSort(
        null,
        byRepo,
        sortBy,
        repoMap
      )
      expect(state.sortedIds).toEqual(fullExpectedIds(byRepo, sortBy, repoMap))

      // Batch merge: update 2, remove 1, add 2, archive 1; verify prev state stays unmutated.
      const prevSnapshot = [...state.sortedIds]
      const nextR1 = r1Rows.slice(0, 69)
      nextR1[0] = { ...nextR1[0], lastActivityAt: 99_999, displayName: 'AAA', manualOrder: 999 }
      nextR1[5] = { ...nextR1[5], isArchived: true }
      nextR1.push(
        makeWorktree({ id: 'aNew1', repoId: 'r1', displayName: 'Mid', lastActivityAt: 333 }),
        makeWorktree({
          id: 'aNew2',
          repoId: 'r1',
          displayName: 'Top',
          smartTier: 'needs-you',
          smartAt: 500
        })
      )
      byRepo = { r1: nextR1, r2: r2Rows }
      const batchState = advanceIncrementalStampSort(state, byRepo, sortBy, repoMap)
      expect(state.sortedIds).toEqual(prevSnapshot)
      expect(batchState.sortedIds).toEqual(fullExpectedIds(byRepo, sortBy, repoMap))
      state = batchState

      // Exceed MAX_INCREMENTAL_DELTA (35 simultaneous edits) -> full sort fallback.
      const massR1 = nextR1.map((w, idx) =>
        idx < 35
          ? {
              ...w,
              lastActivityAt: 50_000 - idx,
              displayName: `Mass ${35 - idx}`,
              manualOrder: idx * 2,
              smartTier: idx % 2 === 0 ? ('working' as const) : undefined,
              smartAt: idx * 10
            }
          : w
      )
      byRepo = { r1: massR1, r2: r2Rows }
      state = advanceIncrementalStampSort(state, byRepo, sortBy, repoMap)
      expect(state.sortedIds).toEqual(fullExpectedIds(byRepo, sortBy, repoMap))

      // Remove an entire repo bucket.
      byRepo = { r1: massR1 }
      state = advanceIncrementalStampSort(state, byRepo, sortBy, repoMap)
      expect(state.sortedIds).toEqual(fullExpectedIds(byRepo, sortBy, repoMap))
    }
  })
})
