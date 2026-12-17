// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { useChecksPanelManualRefresh } from './use-checks-panel-manual-refresh'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'

const REPO = { id: 'repo-1', path: '/fixture/repo', kind: 'git', connectionId: null }
const BRANCH = 'feature'
const PR: PRInfo = {
  number: 7,
  title: 'Fixture PR',
  state: 'open',
  url: 'https://github.com/o/r/pull/7',
  checksStatus: 'success',
  updatedAt: '2026-12-17T00:00:00Z',
  mergeable: 'UNKNOWN',
  headSha: 'abc'
}

afterEach(() => {
  vi.unstubAllGlobals()
})

// Guards #72410: the click's PR read writes the review card, so a second GitHub read must not follow.
it('a GitHub Refresh click reads the PR from GitHub once and still refreshes the review card', async () => {
  const githubPRReads = vi.fn()
  vi.stubGlobal('api', {
    gh: {
      refreshPRNow: async () => {
        githubPRReads('refreshPRNow')
        return { kind: 'found', pr: PR, fetchedAt: 1 }
      }
    },
    hostedReview: {
      forBranch: async () => {
        githubPRReads('hostedReview.forBranch')
        return { review: null, readOutcome: 'provider' }
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local GitHub repo is all these reads use.
  useAppStore.setState({ repos: [REPO as never] })
  const { settings } = useAppStore.getState()
  const prCacheKey = getGitHubPRCacheKey(REPO.path, REPO.id, BRANCH, settings, null, null, true)
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    REPO.path,
    BRANCH,
    settings,
    REPO.id,
    null,
    null,
    true
  )
  const store = useAppStore.getState()
  const model = {
    repo: REPO,
    branch: BRANCH,
    activeWorktreeId: null,
    activeReview: { provider: 'github', number: PR.number },
    hostedReviewCacheKey,
    prCacheKey,
    prNumber: PR.number,
    linkedPR: null,
    fallbackGitHubPRNumber: PR.number,
    panelContextKey: 'ctx',
    panelContextKeyRef: { current: 'ctx' },
    refreshInFlightRef: { current: false },
    refreshRequestKeyRef: { current: null },
    asyncResultKeyRef: { current: '' },
    pollIntervalRef: { current: 30_000 },
    prevChecksRef: { current: '' },
    fetchPRForBranch: store.fetchPRForBranch,
    fetchHostedReviewForBranch: store.fetchHostedReviewForBranch,
    expireGitHubPRRefreshState: store.expireGitHubPRRefreshState,
    fetchPRChecks: async () => [],
    fetchPRComments: async () => [],
    isCurrentAsyncResult: () => true,
    setIsRefreshing: () => {},
    setChecks: () => {},
    setChecksError: () => {},
    setChecksLoading: () => {},
    setComments: () => {},
    setCommentsLoading: () => {},
    setEligibilityRefreshNonce: () => {}
  }
  const { result } = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field a GitHub click without a worktree reads.
    useChecksPanelManualRefresh(model as unknown as ChecksPanelManualRefreshInput)
  )

  await act(async () => result.current.handleRefresh())

  expect(githubPRReads.mock.calls).toEqual([['refreshPRNow']])
  expect(useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data).toMatchObject({
    provider: 'github',
    number: PR.number,
    mergeable: 'UNKNOWN'
  })
})
