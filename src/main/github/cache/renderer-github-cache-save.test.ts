import { describe, expect, it } from 'vitest'
import type { IssueInfo, PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  mergeRendererGitHubCacheSave,
  recordRendererGitHubCacheSnapshot
} from './renderer-github-cache-save'

type GitHubCache = PersistedState['githubCache']

function pr(number: number, title: string): PRInfo {
  return {
    number,
    title,
    state: 'open',
    url: `https://github.com/o/r/pull/${number}`,
    checksStatus: 'success',
    updatedAt: '2027-01-01T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
}

function issue(number: number, title: string): IssueInfo {
  return {
    number,
    title,
    state: 'open',
    url: `https://github.com/o/r/issues/${number}`,
    labels: []
  }
}

function cache(
  prs: Record<string, { data: PRInfo | null; fetchedAt: number }>,
  issues: Record<string, { data: IssueInfo | null; fetchedAt: number }>
): GitHubCache {
  return { pr: prs, issue: issues }
}

describe('mergeRendererGitHubCacheSave', () => {
  it('keeps the newer issue title and entries another window saved when a stale window saves', () => {
    const store = {}
    const base = cache(
      { 'o/r#1': { data: pr(1, 'Old PR'), fetchedAt: 1 } },
      { 'o/r#1': { data: issue(1, 'old'), fetchedAt: 1 } }
    )
    recordRendererGitHubCacheSnapshot(store, 1, base)
    recordRendererGitHubCacheSnapshot(store, 2, base)

    const afterWindowA = mergeRendererGitHubCacheSave(
      store,
      1,
      base,
      cache(
        { 'o/r#1': { data: pr(1, 'Fresh PR'), fetchedAt: 10 } },
        {
          'o/r#1': { data: issue(1, 'Fresh'), fetchedAt: 10 },
          'o/r#2': { data: issue(2, 'Fetched by A'), fetchedAt: 10 }
        }
      )
    )
    expect(afterWindowA.issue['o/r#1'].data?.title).toBe('Fresh')

    const afterWindowB = mergeRendererGitHubCacheSave(
      store,
      2,
      afterWindowA,
      cache(
        { 'o/r#1': { data: pr(1, 'Old PR'), fetchedAt: 1 } },
        {
          'o/r#1': { data: issue(1, 'old'), fetchedAt: 1 },
          'o/r#3': { data: issue(3, 'Fetched by B'), fetchedAt: 11 }
        }
      )
    )

    expect(afterWindowB.issue['o/r#1'].data?.title).toBe('Fresh')
    expect(afterWindowB.issue['o/r#2'].data?.title).toBe('Fetched by A')
    expect(afterWindowB.issue['o/r#3'].data?.title).toBe('Fetched by B')
    expect(afterWindowB.pr['o/r#1'].data?.title).toBe('Fresh PR')
  })

  it('applies an explicit removal by the window that knew the entry, but not removal of a newer entry', () => {
    const store = {}
    const base = cache(
      {},
      {
        'o/r#1': { data: issue(1, 'one'), fetchedAt: 1 },
        'o/r#2': { data: issue(2, 'two'), fetchedAt: 1 }
      }
    )
    recordRendererGitHubCacheSnapshot(store, 1, base)
    recordRendererGitHubCacheSnapshot(store, 2, base)

    const afterWindowA = mergeRendererGitHubCacheSave(
      store,
      1,
      base,
      cache(
        {},
        {
          'o/r#1': { data: issue(1, 'one'), fetchedAt: 1 },
          'o/r#2': { data: issue(2, 'two, refreshed'), fetchedAt: 20 }
        }
      )
    )

    const afterWindowB = mergeRendererGitHubCacheSave(store, 2, afterWindowA, cache({}, {}))

    expect(afterWindowB.issue['o/r#1']).toBeUndefined()
    expect(afterWindowB.issue['o/r#2'].data?.title).toBe('two, refreshed')
  })

  it('accepts newer writes and rejects writes older than the cache main already has', () => {
    const store = {}
    const base = cache({}, { 'o/r#1': { data: issue(1, 'one'), fetchedAt: 1 } })
    recordRendererGitHubCacheSnapshot(store, 1, base)
    const current = cache({}, { 'o/r#1': { data: issue(1, 'fresh'), fetchedAt: 10 } })

    const stale = mergeRendererGitHubCacheSave(
      store,
      1,
      current,
      cache({}, { 'o/r#1': { data: issue(1, 'older'), fetchedAt: 5 } })
    )
    expect(stale.issue['o/r#1'].data?.title).toBe('fresh')

    const newer = mergeRendererGitHubCacheSave(
      store,
      1,
      stale,
      cache({}, { 'o/r#1': { data: issue(1, 'newest'), fetchedAt: 20 } })
    )
    expect(newer.issue['o/r#1'].data?.title).toBe('newest')
  })

  it('saves an entry the window marked stale with fetchedAt 0, unless another window refreshed it', () => {
    const store = {}
    const base = cache(
      { 'o/r#1': { data: pr(1, 'PR'), fetchedAt: 100 } },
      { 'o/r#1': { data: issue(1, 'one'), fetchedAt: 100 } }
    )
    const markedStale = cache(
      { 'o/r#1': { data: pr(1, 'PR'), fetchedAt: 0 } },
      { 'o/r#1': { data: issue(1, 'one'), fetchedAt: 0 } }
    )
    recordRendererGitHubCacheSnapshot(store, 1, base)
    recordRendererGitHubCacheSnapshot(store, 2, base)

    const saved = mergeRendererGitHubCacheSave(store, 1, base, markedStale)
    expect(saved.pr['o/r#1'].fetchedAt).toBe(0)
    expect(saved.issue['o/r#1'].fetchedAt).toBe(0)

    const refreshed = cache(
      { 'o/r#1': { data: pr(1, 'PR refreshed'), fetchedAt: 200 } },
      { 'o/r#1': { data: issue(1, 'one refreshed'), fetchedAt: 200 } }
    )
    expect(mergeRendererGitHubCacheSave(store, 2, refreshed, markedStale)).toBe(refreshed)
  })

  it('does not delete entries on a save with no recorded window snapshot', () => {
    const current = cache({}, { 'o/r#1': { data: issue(1, 'one'), fetchedAt: 1 } })
    const merged = mergeRendererGitHubCacheSave(
      {},
      undefined,
      current,
      cache({}, { 'o/r#2': { data: issue(2, 'two'), fetchedAt: 2 } })
    )
    expect(merged.issue['o/r#1']).toBe(current.issue['o/r#1'])
    expect(merged.issue['o/r#2'].data?.title).toBe('two')
  })
})
