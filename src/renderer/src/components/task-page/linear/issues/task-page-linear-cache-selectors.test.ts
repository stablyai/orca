import { describe, expect, it } from 'vitest'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearWorkspaceError } from '../../../../../../shared/linear/workspace-types'
import { LINEAR_ISSUE_LIST_MAX } from '../../../../../../shared/linear/issue-read-limits'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import {
  settleTaskPageLinearIssueTargetPage,
  shouldRetainTaskPageLinearIssues,
  taskPageLinearIssuesHaveMore,
  updateRetainedTaskPageLinearIssues
} from './task-page-linear-cache-selectors'

const rows = (count: number): string[] => Array.from({ length: count }, (_, i) => `TEST-${i}`)
const issues = (count: number): LinearIssue[] =>
  rows(count).map((id) => ({
    id,
    workspaceId: 'w',
    identifier: id,
    title: id,
    url: `https://linear.app/${id}`,
    state: { name: 'Todo', type: 'unstarted', color: '#888888' },
    team: { id: 'team', name: 'Team', key: 'TEST' },
    labels: [],
    labelIds: [],
    priority: 0,
    updatedAt: '2026-12-01T00:00:00.000Z'
  }))
const partialFailure: LinearWorkspaceError[] = [
  { workspaceId: 'w', type: 'network', message: 'Linear is unavailable' }
]

describe('shouldRetainTaskPageLinearIssues', () => {
  it('keeps the current rows while the wider read is loading or after it fails', () => {
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'loading', data: rows(72) })).toBe(true)
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'error', data: null })).toBe(true)
  })

  it('publishes patched rows during loading or failure when they cover the current page', () => {
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'error', data: rows(108) })).toBe(false)
    expect(
      shouldRetainTaskPageLinearIssues(108, { kind: 'loading', data: { items: rows(108) } })
    ).toBe(false)
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'loading', data: rows(144) })).toBe(false)
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'error', data: rows(72) })).toBe(true)
  })

  it('keeps the current rows when a partially failed read returns fewer rows', () => {
    const shrunk = { items: rows(36), errors: partialFailure }
    const grown = { items: rows(144), errors: partialFailure }
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'data', data: shrunk })).toBe(true)
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'data', data: grown })).toBe(false)
  })

  it('publishes a successful read even when it is smaller', () => {
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'data', data: rows(36) })).toBe(false)
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'data', data: { items: rows(36) } })).toBe(
      false
    )
    expect(shouldRetainTaskPageLinearIssues(108, { kind: 'data', data: [] })).toBe(false)
  })

  it('has nothing to retain for an empty list', () => {
    expect(shouldRetainTaskPageLinearIssues(0, { kind: 'error', data: null })).toBe(false)
  })
})

describe('updateRetainedTaskPageLinearIssues', () => {
  it('shows an edit from a partly failed 60-row read inside the 108 kept rows', () => {
    const kept = issues(108)
    const edited = { ...kept[5]!, title: 'Edited' }
    const partial = kept.slice(0, 60).map((issue) => (issue.id === edited.id ? edited : issue))

    const shown = updateRetainedTaskPageLinearIssues(kept, partial)

    expect(shown).toHaveLength(108)
    expect(shown.map((issue) => issue.id)).toEqual(kept.map((issue) => issue.id))
    expect(shown[5]?.title).toBe('Edited')
    expect(shown[107]).toBe(kept[107])
  })

  it('does not take a row with the same id from another workspace', () => {
    const kept = issues(1)
    const other = { ...kept[0]!, workspaceId: 'other', title: 'Other' }
    expect(updateRetainedTaskPageLinearIssues(kept, [other])).toBe(kept)
  })
})

describe('settleTaskPageLinearIssueTargetPage', () => {
  it('keeps expanding while the target page is not loaded and more rows exist', () => {
    expect(
      settleTaskPageLinearIssueTargetPage({
        page: 3,
        loadedPages: 3,
        canRequestMore: true,
        hasError: false
      })
    ).toBeNull()
  })

  it('opens the target page once its rows are loaded', () => {
    expect(
      settleTaskPageLinearIssueTargetPage({
        page: 3,
        loadedPages: 4,
        canRequestMore: true,
        hasError: false
      })
    ).toBe(3)
  })

  it('stays on the last loaded page when the wider read fails', () => {
    expect(
      settleTaskPageLinearIssueTargetPage({
        page: 3,
        loadedPages: 3,
        canRequestMore: true,
        hasError: true
      })
    ).toBe(2)
  })

  it('stops paging at the 216-row cap', () => {
    const loadedPages = LINEAR_ISSUE_LIST_MAX / LINEAR_ITEM_LIMIT
    const canRequestMore = taskPageLinearIssuesHaveMore(
      { items: [], hasMore: true },
      LINEAR_ISSUE_LIST_MAX
    )
    expect(canRequestMore).toBe(false)
    expect(
      settleTaskPageLinearIssueTargetPage({
        page: loadedPages,
        loadedPages,
        canRequestMore,
        hasError: false
      })
    ).toBe(loadedPages - 1)
  })
})
