// @vitest-environment happy-dom
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  flushPromises,
  jiraIssue,
  otherIssue,
  runtimeMocks,
  saveTitle,
  selectIssue,
  StoreBackedWorkspace,
  toastMocks
} from '../../../__mocks__/jira-issue-workspace-edit-fixture'

function deferredRejectable<T>() {
  let reject!: (error: Error) => void
  const promise = new Promise<T>((_resolve, fail) => {
    reject = fail
  })
  return { promise, reject }
}

beforeEach(() => {
  toastMocks.error.mockReset()
})

describe('JiraIssueWorkspace stale error toast', () => {
  it('suppresses error toast when the issue changes before a field update fails', async () => {
    const pendingUpdate = deferredRejectable<{ ok: true }>()
    runtimeMocks.jiraUpdateIssueForTarget.mockReturnValue(pendingUpdate.promise)

    render(<StoreBackedWorkspace initial={jiraIssue('First title')} />)

    saveTitle('First title', 'Updated title')
    await flushPromises()
    expect(runtimeMocks.jiraUpdateIssueForTarget).toHaveBeenCalledTimes(1)

    act(() => {
      selectIssue(otherIssue)
    })

    await act(async () => {
      pendingUpdate.reject(new Error('save failed'))
    })
    await flushPromises()

    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  it('shows error toast when a field update fails on the active issue', async () => {
    const pendingUpdate = deferredRejectable<{ ok: true }>()
    runtimeMocks.jiraUpdateIssueForTarget.mockReturnValue(pendingUpdate.promise)

    render(<StoreBackedWorkspace initial={jiraIssue('Active title')} />)

    saveTitle('Active title', 'Updated title')
    await flushPromises()
    expect(runtimeMocks.jiraUpdateIssueForTarget).toHaveBeenCalledTimes(1)

    await act(async () => {
      pendingUpdate.reject(new Error('save failed'))
    })
    await flushPromises()

    expect(toastMocks.error).toHaveBeenCalledWith('save failed')
  })
})
