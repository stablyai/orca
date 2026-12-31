// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  getParentPrChecksRefreshCandidates,
  runLimitedParentPrChecksRefreshes
} from '../../hosted-review/folder-checks/parent-pr-checks-refresh'
import { useChecksPanelEntryRefreshAndTitleActions } from './use-checks-panel-entry-refresh-and-title-actions'
import { getWorktreeOperationStore } from '../../source-control/panel/worktree-operation-store'
import type { ChecksPanelGroups } from '../panel/panel-groups'
import { useChecksPanelCreatedReview } from '../review-actions/use-checks-panel-created-review'
import { checksPanelHostedReviewAsyncResultKey } from './checks-panel-async-result-key'
import { buildChecksPanelGitStatusContextKey } from './checks-panel-git-status-snapshot'
import { useChecksPanelPolling } from './use-checks-panel-polling'

const fetchCard = vi.hoisted(() => vi.fn())
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    fetchHostedReviewForBranch: fetchCard,
    updateWorktreeMeta: vi.fn(),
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

function panel(visible = false, entry = false) {
  const panelContextKeyRef = { current: '' }
  const setComments = vi.fn()
  const setChecksError = vi.fn()
  const setCommentsError = vi.fn()
  const setChecksLoading = vi.fn()
  const setCommentsLoading = vi.fn()
  const pollIntervalRef = { current: 60_000 }
  const asyncResultKeyRef = { current: '' }
  const { result, rerender } = renderHook(
    ({ path, isPanelVisible, linked }) => {
      const number = linked ? 8 : 7
      panelContextKeyRef.current = buildChecksPanelGitStatusContextKey({
        repoId: 'repo',
        worktreeId: path,
        worktreePath: path,
        branch: 'main',
        linkedGitLabMR: linked ? number : null,
        runtimeEnvironmentId: null,
        repoConnectionId: null,
        localExecutionScope: 'host',
        pushTarget: {
          remoteName: 'origin',
          branchName: 'main',
          remoteUrl: linked ? 'https://gitlab.example/team/a.git' : undefined
        }
      })
      const project = { host: 'gitlab.example', path }
      const key = checksPanelHostedReviewAsyncResultKey('repo', 'main', 'gitlab', number, project)
      asyncResultKeyRef.current = key
      const card = entry ? useAppStore.getState().hostedReviewCache.repo?.data : null
      const groups = {
        workspace: {
          repo: { id: 'repo', path: '/repo' },
          branch: 'main',
          activeWorktreeId: path,
          operationStore: getWorktreeOperationStore(null, null, undefined)
        },
        panel: {
          isPanelVisible,
          panelContextKey: panelContextKeyRef.current,
          panelContextKeyRef,
          mountedRef: { current: true }
        },
        reviewActions: {},
        eligibility: {},
        title: {},
        reviewData: {},
        review: {
          hostedReviewCacheKey: 'repo',
          isGitLabReviewContext: true,
          linkedGitLabMR: null,
          prNumber: null,
          activeGitLabReview: card ?? { provider: 'gitlab', number, gitlabProject: project }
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields these hooks read are needed.
      const state = groups as unknown as ChecksPanelGroups
      const polling = useChecksPanelPolling(state)
      const created = useChecksPanelCreatedReview({ ...state, polling })
      useChecksPanelEntryRefreshAndTitleActions({
        ...state,
        polling,
        panel: { ...state.panel, isPanelVisible: entry && isPanelVisible }
      })
      return { ...polling, created, card: state.review.activeGitLabReview }
    },
    { initialProps: { path: 'team/a', isPanelVisible: visible, linked: false } }
  )
  return {
    card: result.current.card,
    read: result.current.fetchGitLabDetails,
    created: result.current.created,
    rerender: (path: string, isPanelVisible = false) =>
      rerender({ path, isPanelVisible, linked: false }),
    linkCreated: () => rerender({ path: 'team/a', isPanelVisible: false, linked: true }),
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

it('stops folder PR checks and queued reviews when navigation aborts a pending review', async () => {
  const candidates = getParentPrChecksRefreshCandidates({
    repos: ['a', 'b'].map((id) => ({
      id,
      path: `/${id}`,
      displayName: id,
      badgeColor: '',
      addedAt: 0
    })),
    worktrees: [
      makeWorktree({ id: 'wt-a', repoId: 'a', linkedPR: 7 }),
      makeWorktree({ id: 'wt-b', repoId: 'b' })
    ]
  })
  const controller = new AbortController()
  const review = Promise.withResolvers<HostedReviewInfo>()
  const lastPublished = new Map<string, string>()
  const checksCache = new Map<string, PRCheckDetail[]>()
  const refresh = runLimitedParentPrChecksRefreshes({
    candidates,
    concurrency: 1,
    signal: controller.signal,
    fetchHostedReviewForBranch: () => review.promise,
    fetchPRChecks: async (path) => {
      checksCache.set(path, [])
      return []
    },
    onOutcome: (identity, outcome) => {
      lastPublished.set(identity, outcome.kind)
    }
  })
  expect(lastPublished.get(candidates[0].identity)).toBe('loading')
  controller.abort()
  review.resolve({
    provider: 'github',
    number: 7,
    title: 'PR',
    state: 'open',
    url: 'https://github.com/team/a/pull/7',
    status: 'success',
    updatedAt: '2026-01-01T00:00:00Z',
    mergeable: 'MERGEABLE'
  })
  const outcomes = await refresh
  expect(outcomes).toEqual(new Map())
  expect(lastPublished.get(candidates[0].identity)).toBe('loading')
  expect(lastPublished.has(candidates[1].identity)).toBe(false)
  expect(checksCache.has('/a')).toBe(false)
})

async function creatingReview() {
  const view = panel()
  const card = Promise.withResolvers<null>()
  const started = Promise.withResolvers<void>()
  fetchCard.mockImplementationOnce(() => {
    started.resolve()
    return card.promise
  })
  const created = view.created(
    { provider: 'gitlab', number: 8, url: 'https://gitlab.example/team/a/-/merge_requests/8' },
    true
  )
  await started.promise
  return { view, card, created }
}

it('publishes the created MR after linking it and filling in its push URL', async () => {
  const { view, card, created } = await creatingReview()
  view.linkCreated()
  fetchDetails.mockResolvedValueOnce({ item: {}, comments: [{ body: 'A' }] })
  card.resolve(null)
  await created
  expect(view.setComments).toHaveBeenLastCalledWith([{ body: 'A' }])
})

it('keeps the selected review loading when a previously created MR card arrives', async () => {
  const { view, card, created } = await creatingReview()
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

it('skips entry reads on a fresh GitLab return during cooldown', async ({ onTestFinished }) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(20_000)
  onTestFinished(() => clock.mockRestore())
  fetchDetails.mockResolvedValueOnce({ item: {}, comments: [] })
  fetchCard.mockClear()
  const view = panel(true, true)
  expect(fetchCard).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(view.setChecksLoading).toHaveBeenLastCalledWith(false))
  view.rerender('team/a')
  const { hostedReviewCache } = useAppStore.getState()
  onTestFinished(() => useAppStore.setState({ hostedReviewCache }))
  useAppStore.setState({ hostedReviewCache: { repo: { data: view.card, fetchedAt: 18_000 } } })
  fetchCard.mockClear()
  fetchDetails.mockClear()
  view.rerender('team/a', true)
  expect(fetchCard).not.toHaveBeenCalled()
  expect(fetchDetails).not.toHaveBeenCalled()
})
