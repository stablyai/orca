// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getWorktreeOperationStore } from '../../source-control/panel/worktree-operation-store'
import type { ChecksPanelGroups } from '../panel/panel-groups'
import { useChecksPanelCreatedReview } from '../review-actions/use-checks-panel-created-review'
import { checksPanelHostedReviewAsyncResultKey } from './checks-panel-async-result-key'
import { useChecksPanelPolling } from './use-checks-panel-polling'

const fetchCard = vi.hoisted(() => vi.fn())
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    fetchHostedReviewForBranch: fetchCard,
    setRightSidebarOpen: vi.fn(),
    setRightSidebarTab: vi.fn()
  }
}))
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

function panel(visible = false) {
  const panelContextKeyRef = { current: '' }
  const setComments = vi.fn()
  const setChecksError = vi.fn()
  const setCommentsError = vi.fn()
  const setChecksLoading = vi.fn()
  const setCommentsLoading = vi.fn()
  const pollIntervalRef = { current: 60_000 }
  const asyncResultKeyRef = { current: '' }
  const { result, rerender } = renderHook(
    ({ path, isPanelVisible }) => {
      panelContextKeyRef.current = path
      const project = { host: 'gitlab.example', path }
      const key = checksPanelHostedReviewAsyncResultKey('repo', 'main', 'gitlab', 7, project)
      asyncResultKeyRef.current = key
      const groups = {
        workspace: {
          repo: { id: 'repo', path: '/repo' },
          branch: 'main',
          operationStore: getWorktreeOperationStore(null, null, undefined)
        },
        panel: {
          isPanelVisible,
          panelContextKey: path,
          panelContextKeyRef,
          mountedRef: { current: true },
          contextKeyForGitLabMR: (number: number) => `${path}!${number}`
        },
        reviewActions: {},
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields these two hooks read are needed.
      const state = groups as unknown as ChecksPanelGroups
      const polling = useChecksPanelPolling(state)
      const created = useChecksPanelCreatedReview({ ...state, polling })
      return { ...polling, created }
    },
    { initialProps: { path: 'team/a', isPanelVisible: visible } }
  )
  return {
    read: result.current.fetchGitLabDetails,
    created: result.current.created,
    rerender: (path: string, isPanelVisible = false) => rerender({ path, isPanelVisible }),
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

it('keeps the selected review loading when a previously created MR card arrives', async () => {
  const view = panel()
  const card = Promise.withResolvers<null>()
  fetchCard.mockReturnValueOnce(card.promise)
  const created = view.created(
    { provider: 'gitlab', number: 8, url: 'https://gitlab.example/team/a/-/merge_requests/8' },
    true
  )
  view.rerender('team/b')
  const finish = holdDetails('B')
  const selected = view.read()
  card.resolve(null)
  await created
  expect(view.setCommentsLoading).toHaveBeenLastCalledWith(true)
  finish()
  await selected
  expect(view.setComments).toHaveBeenLastCalledWith([{ body: 'B' }])
  expect(view.setChecksLoading).toHaveBeenLastCalledWith(false)
})

it('reads again on return to a visible project while its old poll is pending', async () => {
  const finish = holdDetails('old')
  const view = panel(true)
  view.rerender('team/b')
  fetchDetails.mockResolvedValueOnce({ item: {}, comments: [{ body: 'fresh' }] })
  view.rerender('team/a', true)
  await waitFor(() => expect(view.setComments).toHaveBeenLastCalledWith([{ body: 'fresh' }]))
  finish()
})
