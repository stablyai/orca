// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JiraComment, JiraIssue } from '../../../../../../shared/jira/jira-types'
import { useJiraIssueCommentSubmission } from './use-jira-issue-comment-submission'

const { jiraAddIssueCommentForTarget, toastError } = vi.hoisted(() => ({
  jiraAddIssueCommentForTarget: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/runtime/jira/runtime-jira-detail-client', () => ({
  jiraAddIssueCommentForTarget
}))

vi.mock('sonner', () => ({
  toast: { error: toastError }
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const issue: JiraIssue = {
  id: '1',
  key: 'ORC-1',
  title: 'Example issue',
  project: { id: 'p1', key: 'ORC', name: 'Orca' },
  issueType: { id: 't1', name: 'Bug' },
  status: { id: 's1', name: 'Open', categoryKey: 'new', categoryName: 'To Do' },
  url: 'https://example.atlassian.net/browse/ORC-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  siteId: 'site-1',
  labels: []
}

function setup() {
  const optimisticCommentsRef = { current: [] as JiraComment[] }
  const requestIdRef = { current: 1 }
  const setCommentDraft = vi.fn()
  const setCommentSubmitting = vi.fn()
  const setComments = vi.fn()
  const rendered = renderHook(() =>
    useJiraIssueCommentSubmission({
      commentDraft: 'Ship it',
      commentSubmitting: false,
      displayed: issue,
      optimisticCommentsRef,
      owner: { kind: 'local' },
      requestIdRef,
      setCommentDraft,
      setCommentSubmitting,
      setComments
    })
  )
  return {
    submit: () => rendered.result.current(),
    requestIdRef,
    setCommentSubmitting
  }
}

beforeEach(() => {
  jiraAddIssueCommentForTarget.mockReset()
  toastError.mockReset()
})

describe('useJiraIssueCommentSubmission', () => {
  it('posts only once on a synchronous double-submit before React disables the button', async () => {
    const pending = deferred<{ ok: true; id: string }>()
    jiraAddIssueCommentForTarget.mockReturnValue(pending.promise)
    const { submit } = setup()

    let first!: Promise<void>
    let second!: Promise<void>
    act(() => {
      first = submit()
      second = submit()
    })

    expect(jiraAddIssueCommentForTarget).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({ ok: true, id: 'c1' })
      await Promise.all([first, second])
    })
  })

  it('suppresses toast.error when the issue changed before the comment request failed', async () => {
    const pending = deferred<{ ok: true; id: string }>()
    jiraAddIssueCommentForTarget.mockReturnValue(pending.promise)
    const { submit, requestIdRef } = setup()

    let request!: Promise<void>
    act(() => {
      request = submit()
      requestIdRef.current = 2
    })

    await act(async () => {
      pending.reject(new Error('network error'))
      await request
    })

    expect(toastError).not.toHaveBeenCalled()
  })
})
