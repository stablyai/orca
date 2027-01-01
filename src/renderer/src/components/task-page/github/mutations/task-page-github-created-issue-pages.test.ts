import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import {
  deleteTaskPageGitHubPendingCreatedIssue,
  getTaskPageGitHubPendingCreatedIssue,
  setTaskPageGitHubMutationQueryKey,
  setTaskPageGitHubPendingCreatedIssue,
  TASK_PAGE_GITHUB_CREATED_ISSUE_RETENTION_MS
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import { materializeTaskPageItemList } from './task-page-github-work-item-mutation-pages'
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
})
