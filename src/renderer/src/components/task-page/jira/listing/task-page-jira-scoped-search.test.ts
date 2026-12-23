import { describe, expect, it, vi } from 'vitest'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import { searchJiraIssuesByInput } from '../../../../../../shared/jira/jira-issue-input-search'
import { searchScopedTaskPageJiraIssues } from './task-page-jira-scoped-search'

const ISSUE: JiraIssue = {
  id: '10001',
  key: 'ABC-1',
  title: 'Fix login',
  url: 'https://jira.example.com/browse/ABC-1',
  project: { id: '10000', key: 'ABC', name: 'ABC' },
  issueType: { id: '1', name: 'Bug' },
  status: { id: '1', name: 'Open', categoryKey: 'new', categoryName: 'To Do' },
  labels: [],
  createdAt: '2026-09-25T00:00:00.000Z',
  updatedAt: '2026-09-25T00:00:00.000Z'
}

const TEXT_ISSUE: JiraIssue = {
  ...ISSUE,
  id: '10002',
  key: 'ABC-2',
  url: 'https://jira.example.com/browse/ABC-2'
}

describe('searchJiraIssuesByInput', () => {
  it('looks up a bare issue number in the selected project, then falls back to its text', async () => {
    const search = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([ISSUE])
    await expect(searchJiraIssuesByInput('400', search, 'input', ['PROJ'])).resolves.toEqual({
      issues: [ISSUE],
      jqlRejection: null
    })
    expect(search.mock.calls).toEqual([['key = "PROJ-400"'], ['text ~ "400*"']])
  })

  it('lists the issue with a bare number first, then the issues that mention it', async () => {
    const search = vi.fn().mockResolvedValueOnce([ISSUE]).mockResolvedValueOnce([TEXT_ISSUE, ISSUE])
    await expect(searchJiraIssuesByInput('1', search, 'input', ['ABC'])).resolves.toEqual({
      issues: [ISSUE, TEXT_ISSUE],
      jqlRejection: null
    })
  })

  it('keeps the key matches of a bare number when its text search fails', async () => {
    const search = vi
      .fn()
      .mockResolvedValueOnce([ISSUE])
      .mockRejectedValueOnce(new Error('Error 500: Internal error'))
    await expect(searchJiraIssuesByInput('1', search, 'input', ['ABC'])).resolves.toEqual({
      issues: [ISSUE],
      jqlRejection: null
    })
  })

  it('retries a multi-project lookup without the keys Jira says are missing', async () => {
    const search = vi
      .fn()
      .mockRejectedValueOnce(
        new Error("Error 400: An issue with key 'BET-400' does not exist for field 'key'.")
      )
      .mockResolvedValueOnce([ISSUE])
      .mockResolvedValueOnce([])
    await expect(
      searchJiraIssuesByInput('400', search, 'input', ['ALP', 'BET', 'CAT'])
    ).resolves.toEqual({ issues: [ISSUE], jqlRejection: null })
    expect(search.mock.calls).toEqual([
      ['key in ("ALP-400", "BET-400", "CAT-400")'],
      ['key in ("ALP-400", "CAT-400")'],
      ['text ~ "400*"']
    ])
  })
})

describe('searchScopedTaskPageJiraIssues', () => {
  it('searches the text alone when the key lookup across projects exceeds the request limit', async () => {
    const projects = Array.from({ length: 700 }, (_, index) => ({
      id: String(index),
      key: `PROJECT${index}`,
      name: `Project ${index}`
    }))
    const search = vi.fn().mockResolvedValue([ISSUE])
    await searchScopedTaskPageJiraIssues('400', search, 'input', false, null, projects)
    expect(search.mock.calls).toEqual([['text ~ "400*"']])
  })
})
