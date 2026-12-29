// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { checksPanelHostedReviewAsyncResultKey } from './checks-panel-async-result-key'
import { useChecksPanelPolling, type ChecksPanelPollingGroups } from './use-checks-panel-polling'

const fetchDetails = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: () => ({ workItemDetails: fetchDetails })
}))

afterEach(cleanup)

function holdDetails(body: string) {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  fetchDetails.mockReturnValueOnce(pending.then(() => ({ item: {}, comments: [{ body }] })))
  return finish
}

function panel() {
  const setComments = vi.fn()
  const setChecksError = vi.fn()
  const setCommentsError = vi.fn()
  const setChecksLoading = vi.fn()
  const setCommentsLoading = vi.fn()
  const pollIntervalRef = { current: 60_000 }
  const asyncResultKeyRef = { current: '' }
  const { result, rerender } = renderHook(
    (path: string) => {
      const project = { host: 'gitlab.example', path }
      const key = checksPanelHostedReviewAsyncResultKey('repo', 'main', 'gitlab', 7, project)
      asyncResultKeyRef.current = key
      const groups = {
        workspace: { repo: { id: 'repo', path: '/repo' }, branch: 'main' },
        panel: { isPanelVisible: false },
        review: {
          hostedReviewCacheKey: 'repo',
          activeGitLabReview: { number: 7, gitlabProject: project }
        },
        activeRead: {
          stateRequestKey: key,
          isCurrentAsyncResult: (target: string) => target === asyncResultKeyRef.current
        },
        checksRead: { setChecks: vi.fn(), setChecksError, setChecksLoading },
        commentsRead: { setComments, setCommentsError, setCommentsLoading },
        readTracking: {
          asyncResultKeyRef,
          pollIntervalRef,
          prevChecksRef: { current: '' },
          gitLabProjectRefRef: { current: null }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only fields read by hidden-panel polling are needed.
      return useChecksPanelPolling(groups as unknown as ChecksPanelPollingGroups)
    },
    { initialProps: 'team/a' }
  )
  return {
    read: result.current.fetchGitLabDetails,
    rerender,
    setComments,
    setChecksError,
    setCommentsError,
    setChecksLoading,
    setCommentsLoading,
    pollIntervalRef
  }
}

it('keeps the newer discussion when an earlier poll finishes last', async () => {
  const { read, setComments } = panel()
  const finish = holdDetails('old')
  const poll = read({ background: true })
  fetchDetails.mockResolvedValueOnce({ item: {}, comments: [{ body: 'new' }] })
  await read()
  finish()
  await poll
  expect(setComments).toHaveBeenLastCalledWith([{ body: 'new' }])
})

it('ignores an obsolete failure while the replacement is loading', async () => {
  const view = panel()
  fetchDetails.mockRejectedValueOnce(new Error('offline'))
  const poll = view.read()
  const finish = holdDetails('new')
  const refresh = view.read()
  await poll
  expect(view.setChecksError).not.toHaveBeenCalled()
  expect(view.setCommentsError).not.toHaveBeenCalled()
  expect(view.pollIntervalRef.current).toBe(60_000)
  expect(view.setChecksLoading).toHaveBeenLastCalledWith(true)
  expect(view.setCommentsLoading).toHaveBeenLastCalledWith(true)
  finish()
  await refresh
  expect(view.setChecksLoading).toHaveBeenLastCalledWith(false)
})

it('drops a missing result after switching projects and back without another read', async () => {
  const { read, rerender, setChecksError } = panel()
  fetchDetails.mockResolvedValueOnce(null)
  const poll = read()
  rerender('team/b')
  rerender('team/a')
  await poll
  expect(setChecksError).not.toHaveBeenCalled()
})
