import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { useAppStore } from '@/store'
import {
  getTaskPageGitHubPendingCreatedIssue,
  setSoftHiddenItemKeys,
  setTaskPageGitHubMutationQueryKey,
  setTaskPageGitHubPendingCreatedIssue,
  TASK_PAGE_GITHUB_CREATED_ISSUE_RETENTION_MS,
  updateSoftHiddenItemKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import {
  materializeTaskPageItemList,
  overlayPendingOnTaskPagePages,
  pruneTaskPagePagesAfterCreatedRelease
} from './task-page-github-work-item-mutation-pages'
import { taskPageGitHubItemKey } from '@/store/github/task-records/task-page-github-work-item-mutation-keys'

const QUERY = 'q-1'

function workItem(number: number, updatedAt: string): GitHubWorkItem {
  return {
    id: `issue:${String(number)}`,
    repoId: 'repo-1',
    type: 'issue',
    number,
    title: `Issue ${String(number)}`,
    state: 'open',
    url: `https://github.com/o/r/issues/${String(number)}`,
    labels: [],
    assignees: [],
    updatedAt,
    createdAt: updatedAt,
    author: 'alice'
  }
}

function registerCreated(item: GitHubWorkItem, query = 'is:issue is:open'): void {
  setTaskPageGitHubMutationQueryKey(QUERY)
  setTaskPageGitHubPendingCreatedIssue({
    itemKey: taskPageGitHubItemKey(item.repoId, item.id),
    repoId: item.repoId,
    itemId: item.id,
    queryKey: QUERY,
    item,
    filter: { query, identityLogin: 'alice', body: '' },
    createdAt: Date.now()
  })
}

afterEach(() => {
  useAppStore.setState({ repos: [] })
  vi.useRealTimers()
  // Query-key churn is the registry's clear point; move it to forget every entry.
  setTaskPageGitHubMutationQueryKey(`${QUERY}-reset-${String(Math.random())}`)
})

describe('pending-created registry', () => {
  it('drops entries when the mutation query key changes', () => {
    registerCreated(workItem(12, '2026-01-01T00:00:00Z'))
    setTaskPageGitHubMutationQueryKey('other-query')
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:12')).toBeUndefined()
  })
})

describe('materializeTaskPageItemList with a created issue', () => {
  it('injects the created row into page zero while the search index lacks it', () => {
    const created = workItem(21, '2026-01-02T00:00:00Z')
    registerCreated(created)
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(20, '2026-01-01T00:00:00Z')],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 0
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:21', 'issue:20'])
  })

  it('never injects onto deeper pages', () => {
    const created = workItem(22, '2026-01-02T00:00:00Z')
    registerCreated(created)
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(20, '2026-01-01T00:00:00Z')],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 1
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:20'])
  })

  it('keeps an existing created row on page zero refreshes and lets the network row take over', () => {
    const created = workItem(23, '2026-01-02T00:00:00Z')
    registerCreated(created)
    const authoritative = { ...workItem(23, '2026-01-02T00:00:00Z'), title: 'Renamed by server' }
    const rows = materializeTaskPageItemList({
      networkItems: [authoritative],
      previousItems: [created, workItem(9, '2025-12-01T00:00:00Z')],
      queryKey: QUERY,
      pageIndex: 0
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.title).toBe('Renamed by server')
    // Why: once the search answers, the retention entry is released so a later miss shows the miss.
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:23')).toBeUndefined()
  })

  it('keeps every search row on a full page, since no later page holds a dropped one', () => {
    registerCreated(workItem(24, '2026-01-03T00:00:00Z'))
    registerCreated(workItem(25, '2026-01-04T00:00:00Z'))
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(20, '2026-01-01T00:00:00Z'), workItem(19, '2025-12-31T00:00:00Z')],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 0
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:25', 'issue:24', 'issue:20', 'issue:19'])
  })

  it('does not bring back a created issue that an edit took out of the filter', () => {
    const created = workItem(27, '2026-01-03T00:00:00Z')
    registerCreated(created)
    const itemKey = taskPageGitHubItemKey('repo-1', 'issue:27')
    setSoftHiddenItemKeys([itemKey])
    // A hard refresh drops the hide before it rebuilds the page.
    updateSoftHiddenItemKey(itemKey, false)
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(20, '2026-01-01T00:00:00Z')],
      previousItems: [created],
      queryKey: QUERY,
      pageIndex: 0
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:20'])
  })

  it.each([
    { edit: 'close', change: { state: 'closed' as const } },
    { edit: 'required label removal', change: { labels: { bug: false } } }
  ])('leaves the row out only once a $edit on its task record succeeds', ({ change }) => {
    const repo: Repo = { id: 'repo-1', path: '/r', displayName: 'r', badgeColor: '', addedAt: 0 }
    useAppStore.setState({ repos: [repo] })
    const cache = useAppStore.getState().githubTaskCache
    const binding = cache?.capture(repo)
    if (!cache || !binding) {
      throw new Error('the local repo must be tracked')
    }
    const created = { ...workItem(28, '2026-01-03T00:00:00Z'), labels: ['bug'] }
    registerCreated(created, 'is:issue is:open label:bug')
    const refresh = (): string[] =>
      materializeTaskPageItemList({
        networkItems: [workItem(20, '2026-01-01T00:00:00Z')],
        previousItems: [created],
        queryKey: QUERY,
        pageIndex: 0
      }).map((row) => row.id)
    cache.operation(created, binding, change)(false)
    expect(refresh()).toEqual(['issue:28', 'issue:20'])
    cache.operation(created, binding, change)(true)
    expect(refresh()).toEqual(['issue:20'])
  })

  it('keeps cross-repo recency order with the created row on top when every row carries createdAt', () => {
    // Why: sortWorkItemsByRecency falls back to number order for the whole page if any row
    // lacks createdAt, which shuffled the page and buried the new row (#98799 review P1).
    const created = { ...workItem(3, '2026-01-05T00:00:00Z'), repoId: 'repo-2' }
    registerCreated(created)
    const rows = materializeTaskPageItemList({
      networkItems: [
        { ...workItem(90, '2026-01-01T00:00:00Z'), createdAt: '2025-06-01T00:00:00Z' },
        {
          ...workItem(5, '2026-01-02T00:00:00Z'),
          repoId: 'repo-2',
          createdAt: '2026-01-01T00:00:00Z'
        }
      ],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 0
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:3', 'issue:5', 'issue:90'])
  })

  it('releases retention when a later page materialization sees the issue in search rows', () => {
    // Why: quiet refreshes of deeper pages land through materialize with pageIndex > 0;
    // adoption must end retention there too, while injection stays page-zero-only.
    const created = workItem(41, '2026-01-05T00:00:00Z')
    registerCreated(created)
    const rows = materializeTaskPageItemList({
      networkItems: [created, workItem(40, '2026-01-04T00:00:00Z')],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 1
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:41', 'issue:40'])
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:41')).toBeUndefined()
  })

  it('never releases retention from a rendered page passed to the overlay', () => {
    // Why: the overlay receives pages that already contain the injected stub (cache
    // reconciliation); releasing there would retire retention before search adopted the row.
    const created = workItem(44, '2026-01-06T00:00:00Z')
    registerCreated(created)
    overlayPendingOnTaskPagePages([[created, workItem(20, '2026-01-01T00:00:00Z')]])
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:44')).toBeDefined()
  })

  it('prunes the stale created copy from cached pages after adoption elsewhere', () => {
    const created = workItem(45, '2026-01-06T00:00:00Z')
    registerCreated(created)
    const nextPages = pruneTaskPagePagesAfterCreatedRelease(
      [
        [created, workItem(20, '2026-01-01T00:00:00Z')],
        [created, workItem(40, '2026-01-02T00:00:00Z')]
      ],
      new Set([taskPageGitHubItemKey('repo-1', 'issue:45')]),
      1
    )
    expect(nextPages[0]?.map((row) => row.id)).toEqual(['issue:20'])
    // The fetched page keeps its authoritative row: only the stale copies are pruned.
    expect(nextPages[1]?.map((row) => row.id)).toEqual(['issue:45', 'issue:40'])
  })

  it('expired entries neither inject nor retain', () => {
    vi.useFakeTimers()
    const created = workItem(25, '2026-01-04T00:00:00Z')
    registerCreated(created)
    vi.advanceTimersByTime(TASK_PAGE_GITHUB_CREATED_ISSUE_RETENTION_MS + 1)
    const injected = materializeTaskPageItemList({
      networkItems: [workItem(20, '2026-01-01T00:00:00Z')],
      previousItems: [created],
      queryKey: QUERY,
      pageIndex: 0
    })
    expect(injected.map((row) => row.id)).toEqual(['issue:20'])
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:25')).toBeUndefined()
  })

  it.each([
    {
      name: 'created on the first copy, only the second returned',
      createdHost: 'local' as const,
      refreshes: [
        {
          returnedHosts: ['ssh:remote'] as const,
          expectHosts: ['local'] as const,
          expectPending: true
        }
      ]
    },
    {
      name: 'created on the first copy, both returned, then refreshed again',
      createdHost: 'local' as const,
      refreshes: [
        {
          returnedHosts: ['local', 'ssh:remote'] as const,
          expectHosts: ['local'] as const,
          expectTitle: 'Search row from local',
          expectPending: false
        },
        {
          returnedHosts: ['local', 'ssh:remote'] as const,
          expectHosts: ['local'] as const,
          expectPending: false
        }
      ]
    },
    {
      name: 'created on the second copy, only the first returned',
      createdHost: 'ssh:remote' as const,
      refreshes: [
        {
          returnedHosts: ['local'] as const,
          expectHosts: ['ssh:remote'] as const,
          expectPending: true
        }
      ]
    },
    {
      name: 'created on the first copy, closed from details, only the second returned',
      createdHost: 'local' as const,
      closeFromDetails: true,
      refreshes: [
        {
          returnedHosts: ['ssh:remote'] as const,
          expectHosts: [] as const,
          expectPending: true
        }
      ]
    },
    {
      name: 'created on the first copy, closed from details, neither returned then both',
      createdHost: 'local' as const,
      closeFromDetails: true,
      refreshes: [
        {
          returnedHosts: [] as const,
          expectHosts: [] as const,
          expectPending: true
        },
        {
          returnedHosts: ['local', 'ssh:remote'] as const,
          expectHosts: ['local'] as const,
          expectProjectedState: 'closed' as const,
          expectPending: false
        }
      ]
    },
    {
      name: 'shown on page one from the first copy while a later page also holds the second copy',
      previousHosts: ['local', 'local', 'ssh:remote'] as const,
      refreshes: [
        {
          returnedHosts: ['local', 'ssh:remote'] as const,
          expectHosts: ['local'] as const,
          expectPending: false
        }
      ]
    }
  ])(
    'keeps an issue on its host when two copies share a repo id ($name)',
    ({ createdHost, closeFromDetails, previousHosts, refreshes }) => {
      const localRepo: Repo = {
        id: 'repo-1',
        path: '/a',
        displayName: 'a',
        badgeColor: '',
        addedAt: 0,
        executionHostId: 'local'
      }
      const remoteRepo: Repo = {
        id: 'repo-1',
        path: '/b',
        displayName: 'b',
        badgeColor: '',
        addedAt: 0,
        connectionId: 'remote',
        executionHostId: 'ssh:remote'
      }
      let previousItems: GitHubWorkItem[] = []
      if (createdHost) {
        const created = { ...workItem(51, '2026-01-07T00:00:00Z'), repoHostId: createdHost }
        registerCreated(created)
        previousItems = [created]
        if (closeFromDetails) {
          useAppStore.setState({ repos: [localRepo, remoteRepo] })
          const cache = useAppStore.getState().githubTaskCache
          const repo = getWorkItemRepo(useAppStore.getState().repos, created)
          const binding = cache?.capture(repo)
          if (!cache || !binding) {
            throw new Error('the creating repo must be tracked')
          }
          cache.operation(created, binding, { state: 'closed' })(true)
        }
      } else {
        setTaskPageGitHubMutationQueryKey(QUERY)
        previousItems = (previousHosts ?? []).map((repoHostId) => ({
          ...workItem(51, '2026-01-07T00:00:00Z'),
          repoHostId
        }))
      }
      for (const step of refreshes) {
        const networkItems = step.returnedHosts.map((repoHostId) => ({
          ...workItem(51, '2026-01-07T00:00:00Z'),
          repoHostId,
          title: `Search row from ${repoHostId}`
        }))
        previousItems = materializeTaskPageItemList({
          networkItems,
          previousItems,
          queryKey: QUERY,
          pageIndex: 0
        })
        expect(previousItems.map((row) => row.repoHostId)).toEqual(step.expectHosts)
        expect(Boolean(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:51'))).toBe(
          step.expectPending
        )
        if ('expectTitle' in step && step.expectTitle) {
          expect(previousItems[0]?.title).toBe(step.expectTitle)
        }
        if ('expectProjectedState' in step && step.expectProjectedState) {
          const projected = useAppStore.getState().githubTaskCache?.projectItem(previousItems[0])
          expect(projected?.state).toBe(step.expectProjectedState)
        }
      }
    }
  )
})
