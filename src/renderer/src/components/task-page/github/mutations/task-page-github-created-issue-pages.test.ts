import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import { useAppStore } from '@/store'
import {
  getTaskPageGitHubPendingCreatedIssue,
  releaseTaskPageGitHubCreatedIssuesSeen,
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
import { reconcileTaskPagePagesWithWorkItemsCache } from '../../task-page-cache-selectors'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { repoIssueKey } from '@/lib/work-items/github/github-task-target'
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
      new Set([repoIssueKey(created)]),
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

  describe('with the repository on two computers', () => {
    const creating: Repo = {
      id: 'repo-1',
      path: '/a',
      displayName: 'a',
      badgeColor: '',
      addedAt: 0
    }
    const other: Repo = { ...creating, path: '/b', executionHostId: 'ssh:b', connectionId: 'b' }
    const onCreating = (item: GitHubWorkItem): GitHubWorkItem => ({ ...item, repoHostId: 'local' })
    const onOther = (item: GitHubWorkItem): GitHubWorkItem => ({ ...item, repoHostId: 'ssh:b' })

    function createIssue(number: number): GitHubWorkItem {
      useAppStore.setState({ repos: [creating, other] })
      const created = onCreating(workItem(number, '2026-01-03T00:00:00Z'))
      useAppStore.getState().githubTaskCache.recordCreated(created)
      registerCreated(created)
      return created
    }
    function close(item: GitHubWorkItem): void {
      const { githubTaskCache: cache, repos } = useAppStore.getState()
      const binding = cache.capture(getWorkItemRepo(repos, item))
      if (!binding) {
        throw new Error('the creating repo must be tracked')
      }
      cache.operation(item, binding, { state: 'closed' })(true)
    }
    const pageOne = (
      networkItems: GitHubWorkItem[],
      previousItems: GitHubWorkItem[]
    ): GitHubWorkItem[] =>
      materializeTaskPageItemList({ networkItems, previousItems, queryKey: QUERY, pageIndex: 0 })
    const shown = (rows: readonly GitHubWorkItem[]): (string | undefined)[][] =>
      rows
        .map((row) => useAppStore.getState().githubTaskCache.projectItem(row))
        .map((row) => [row.repoHostId, row.state, row.title])

    it('keeps a closed issue closed on its computer after its wait ends', () => {
      vi.useFakeTimers()
      const created = createIssue(50)
      close(created)
      const missed = pageOne([], [created])
      vi.advanceTimersByTime(TASK_PAGE_GITHUB_CREATED_ISSUE_RETENTION_MS + 1)
      const rows = [onOther(created)]
      // React StrictMode builds the list twice from the same input.
      for (const built of [pageOne(rows, missed), pageOne(rows, missed)]) {
        expect(shown(built)).toEqual([['local', 'closed', 'Issue 50']])
      }
    })

    it("shows its own copy even when the other computer's is newer, in either order", () => {
      const created = createIssue(51)
      const own = { ...created, title: 'own' }
      const theirs = { ...onOther(created), title: 'theirs', updatedAt: '2026-01-04T00:00:00Z' }
      const overlay = (items: GitHubWorkItem[]) => shown(overlayPendingOnTaskPagePages([items])[0])
      expect(overlay([own, theirs])).toEqual([['local', 'open', 'own']])
      expect(overlay([theirs, own])).toEqual([['local', 'open', 'own']])
      expect(overlay([theirs])).toEqual([['local', 'open', 'theirs']])
    })

    it('shows the same row after the page is redrawn from the cached lists', () => {
      const created = createIssue(54)
      const own = { ...created, title: 'old', updatedAt: '2026-01-01T00:00:00Z' }
      const theirs: GitHubWorkItem = {
        ...onOther(created),
        title: 'new',
        state: 'closed',
        updatedAt: '2026-01-02T00:00:00Z'
      }
      for (const copies of [
        [own, theirs],
        [theirs, own]
      ]) {
        const built = pageOne(copies, [created])
        const redrawn = reconcileTaskPagePagesWithWorkItemsCache(
          [built],
          copies.map((copy) => ({ data: [copy], fetchedAt: 0 }))
        )
        expect([built, redrawn[0] ?? []].map(shown)).toEqual([
          [['local', 'open', 'old']],
          [['local', 'open', 'old']]
        ])
      }
    })

    it("leaves another repository's issue with the same number alone", () => {
      const created = createIssue(52)
      const unrelated = { ...onOther(created), url: 'https://github.com/upstream/r/issues/52' }
      const first = pageOne([unrelated], [created])
      expect(first.map((row) => row.repoHostId)).toEqual(['ssh:b'])
      expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:52')).toBeDefined()
      const released = releaseTaskPageGitHubCreatedIssuesSeen([created])
      expect(pruneTaskPagePagesAfterCreatedRelease([first, [created]], released, 1)[0]).toEqual(
        first
      )
    })

    it('forgets the computer once its repository is removed, even if it is added again', () => {
      const created = createIssue(53)
      useAppStore.setState({ repos: [other] })
      useAppStore.setState({ repos: [creating, other] })
      expect(shown(pageOne([onOther(created)], []))).toEqual([['ssh:b', 'open', 'Issue 53']])
    })
  })
})
