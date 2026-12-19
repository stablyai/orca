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
  useAppStore.setState({ repos: [], prCache: {}, hostedReviewCache: {}, prRefreshStates: {} })
})

async function runGitHubRefreshClicks(clicks: number) {
  let refreshPRNowCalls = 0
  let hostedReviewForBranchCalls = 0
  vi.stubGlobal('api', {
    gh: {
      refreshPRNow: async () => {
        refreshPRNowCalls += 1
        return {
          kind: 'found',
          pr: { ...PR, title: `Fixture PR #${refreshPRNowCalls}` },
          fetchedAt: refreshPRNowCalls
        }
      }
    },
    hostedReview: {
      forBranch: async () => {
        hostedReviewForBranchCalls += 1
        return { review: null, readOutcome: 'provider' }
      }
    }
  })
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local GitHub repo is all these reads use.
    repos: [REPO as never],
    prCache: {},
    hostedReviewCache: {},
    prRefreshStates: {}
  })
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
  const { result, unmount } = renderHook(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field a GitHub click without a worktree reads.
    useChecksPanelManualRefresh(model as unknown as ChecksPanelManualRefreshInput)
  )

  try {
    for (let i = 0; i < clicks; i += 1) {
      await act(async () => result.current.handleRefresh())
    }
    return {
      refreshPRNowCalls,
      hostedReviewForBranchCalls,
      reviewCard: useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]?.data
    }
  } finally {
    unmount()
  }
}

// Guards #72410: the click's PR read writes the review card, so a second GitHub read must not follow.
it('GitHub Refresh clicks read the PR from GitHub once per click at N=10 and 10N=100 and still refresh the review card', async () => {
  const atN = await runGitHubRefreshClicks(10)
  const at10N = await runGitHubRefreshClicks(100)

  expect({
    atN: {
      refreshPRNow: atN.refreshPRNowCalls,
      hostedReviewForBranch: atN.hostedReviewForBranchCalls
    },
    at10N: {
      refreshPRNow: at10N.refreshPRNowCalls,
      hostedReviewForBranch: at10N.hostedReviewForBranchCalls
    }
  }).toEqual({
    atN: { refreshPRNow: 10, hostedReviewForBranch: 0 },
    at10N: { refreshPRNow: 100, hostedReviewForBranch: 0 }
  })
  expect(atN.reviewCard).toMatchObject({
    provider: 'github',
    number: PR.number,
    title: 'Fixture PR #10',
    mergeable: 'UNKNOWN'
  })
  expect(at10N.reviewCard).toMatchObject({
    provider: 'github',
    number: PR.number,
    title: 'Fixture PR #100',
    mergeable: 'UNKNOWN'
  })
})
