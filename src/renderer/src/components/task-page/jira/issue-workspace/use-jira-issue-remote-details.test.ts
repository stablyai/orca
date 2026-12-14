// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { JiraComment, JiraIssue } from '../../../../../../shared/jira/jira-types'
import { useJiraIssueRemoteDetails } from './use-jira-issue-remote-details'

const detailClient = vi.hoisted(() => ({
  jiraIssueCommentsForTarget: vi.fn(),
  jiraListTransitionsForTarget: vi.fn()
}))
vi.mock('@/runtime/jira/runtime-jira-detail-client', () => detailClient)

const issue: JiraIssue = {
  id: '10001',
  key: 'ENG-1',
  siteId: 'site-1',
  title: 'Issue',
  url: 'https://example.atlassian.net/browse/ENG-1',
  project: { id: '1', key: 'ENG', name: 'Engineering' },
  issueType: { id: '1', name: 'Task' },
  status: { id: '1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
  labels: [],
  updatedAt: '2026-09-01T00:00:00.000Z',
  createdAt: '2026-09-01T00:00:00.000Z'
}

describe('useJiraIssueRemoteDetails', () => {
  it('shows comment and status-change load failures without the Electron IPC wrapper', async () => {
    detailClient.jiraIssueCommentsForTarget.mockRejectedValue(
      new Error("Error invoking remote method 'jira:getComments': Error: fetch failed")
    )
    detailClient.jiraListTransitionsForTarget.mockRejectedValue(
      new Error("Error invoking remote method 'jira:listTransitions': Error: fetch failed")
    )
    const requestIdRef = { current: 1 }
    const optimisticCommentsRef: { current: JiraComment[] } = { current: [] }
    const { result } = renderHook(() =>
      useJiraIssueRemoteDetails({ kind: 'local' }, requestIdRef, optimisticCommentsRef)
    )

    await act(async () => {
      await result.current.loadComments(issue, 1)
      await result.current.loadTransitions(issue, 1)
    })

    expect(result.current.commentsError).toBe('fetch failed')
    expect(result.current.transitionsError).toBe('fetch failed')
  })
})
