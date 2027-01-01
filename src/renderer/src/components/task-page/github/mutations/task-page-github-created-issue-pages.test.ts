import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import {
  deleteTaskPageGitHubPendingCreatedIssue,
  getTaskPageGitHubPendingCreatedIssue,
  setPendingTaskPageGitHubOp,
  setTaskPageGitHubMutationQueryKey,
  setTaskPageGitHubPendingCreatedIssue,
  TASK_PAGE_GITHUB_CREATED_ISSUE_RETENTION_MS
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

function registerCreated(item: GitHubWorkItem): void {
  setTaskPageGitHubMutationQueryKey(QUERY)
  setTaskPageGitHubPendingCreatedIssue({
    itemKey: taskPageGitHubItemKey(item.repoId, item.id),
    repoId: item.repoId,
    itemId: item.id,
    queryKey: QUERY,
    item,
    createdAt: Date.now()
  })
}

afterEach(() => {
  vi.useRealTimers()
  // Query-key churn is the registry's clear point; move it to forget every entry.
  setTaskPageGitHubMutationQueryKey(`${QUERY}-reset-${String(Math.random())}`)
})

describe('pending-created registry', () => {
  it('stores and deletes entries by repo and item key', () => {
    const created = workItem(11, '2026-01-01T00:00:00Z')
    registerCreated(created)
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:11')?.item).toBe(created)
    deleteTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:11')
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:11')).toBeUndefined()
  })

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

  it('trims the last slot when the injection overflows the page size', () => {
    const created = workItem(24, '2026-01-03T00:00:00Z')
    registerCreated(created)
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(20, '2026-01-01T00:00:00Z'), workItem(19, '2025-12-31T00:00:00Z')],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 0,
      pageSize: 2
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:24', 'issue:20'])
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

  it('trims unprotected network rows before a row a pending operation still owns', () => {
    setTaskPageGitHubMutationQueryKey(QUERY)
    const created = workItem(31, '2026-01-03T00:00:00Z')
    setTaskPageGitHubPendingCreatedIssue({
      itemKey: taskPageGitHubItemKey(created.repoId, created.id),
      repoId: created.repoId,
      itemId: created.id,
      queryKey: QUERY,
      item: created,
      createdAt: Date.now()
    })
    const opTail = workItem(7, '2026-01-01T00:00:00Z')
    setPendingTaskPageGitHubOp({
      generation: 1,
      key: { sourceScope: null, repoId: 'repo-1', itemId: opTail.id, opKey: 'state' },
      previous: { state: 'open' },
      next: { state: 'closed' },
      skipMeQualifiers: false,
      startedAt: Date.now()
    })
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(30, '2026-01-02T00:00:00Z'), opTail],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 0,
      pageSize: 2
    })
    // Why: the injected row may evict a plain search row, never one an in-flight action owns.
    expect(rows.map((row) => row.id)).toEqual(['issue:31', 'issue:7'])
  })

  it('trims to the page budget when the created row arrives via retention, not injection', () => {
    const created = workItem(33, '2026-01-05T00:00:00Z')
    registerCreated(created)
    // Why: the row already sits on the page (retention path); the budget still applies.
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(32, '2026-01-04T00:00:00Z')],
      previousItems: [created],
      queryKey: QUERY,
      pageIndex: 0,
      pageSize: 1
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:33'])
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

  it('evicts repeatedly when several created rows overflow one page', () => {
    const first = workItem(42, '2026-01-05T00:00:00Z')
    const second = workItem(43, '2026-01-06T00:00:00Z')
    registerCreated(first)
    registerCreated(second)
    const rows = materializeTaskPageItemList({
      networkItems: [workItem(20, '2026-01-01T00:00:00Z'), workItem(19, '2025-12-31T00:00:00Z')],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 0,
      pageSize: 2
    })
    expect(rows.map((row) => row.id)).toEqual(['issue:43', 'issue:42'])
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

  it('logs the decision reason when search adoption releases a created row', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const created = workItem(26, '2026-01-05T00:00:00Z')
    registerCreated(created)
    materializeTaskPageItemList({
      networkItems: [created],
      previousItems: [],
      queryKey: QUERY,
      pageIndex: 0
    })
    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('task-created-issue'),
      expect.objectContaining({ reason: 'created-release-by-search', itemId: 'issue:26' })
    )
  })

  it('expired entries neither inject nor retain', () => {
    vi.useFakeTimers()
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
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
    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('task-created-issue'),
      expect.objectContaining({ reason: 'created-release-expired', itemId: 'issue:25' })
    )
  })
})
