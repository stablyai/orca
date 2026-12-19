// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useChecksPanelCreatedReview } from '../../checks-panel/review-actions/use-checks-panel-created-review'
import { useSourceControlHostedReviewCreated } from './use-hosted-review-created'

const { warningToast } = vi.hoisted(() => ({ warningToast: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning: warningToast, success: vi.fn(), error: vi.fn() } }))

afterEach(() => {
  cleanup()
  warningToast.mockReset()
})

const repo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#000000',
  addedAt: 0
}
const created = {
  provider: 'gitcode' as const,
  number: 12,
  url: 'https://gitcode.com/team/repo/merge_requests/12'
}

it('reports workspace link save failure instead of refreshing an unsaved GitCode PR', async () => {
  const fetchHostedReviewForBranch = vi.fn(async () => null)
  const setRightSidebarTab = vi.fn()
  const updateWorktreeMeta = vi.fn(async () => ({ ok: false as const, error: 'Host unreachable' }))

  const sc = renderHook(() =>
    useSourceControlHostedReviewCreated({
      activeRepo: repo,
      activeWorktreeId: 'wt-1',
      branchName: 'feature',
      fallbackGitHubPRNumber: null,
      fetchHostedReviewForBranch,
      fetchPRForBranch: vi.fn(async () => null),
      linkedAzureDevOpsPR: null,
      linkedBitbucketPR: null,
      linkedGitHubPR: null,
      linkedGitLabMR: null,
      linkedGiteaPR: null,
      refreshActiveGitStatusAfterMutation: vi.fn(async () => {}),
      setRightSidebarOpen: vi.fn(),
      setRightSidebarTab,
      updateWorktreeMeta
    })
  )

  const scOutcome = await sc.result.current.handlePullRequestCreated(created)
  expect(scOutcome).toEqual({
    ok: false,
    error:
      'Pull Request #12 was created (https://gitcode.com/team/repo/merge_requests/12), but Orca could not save the workspace link. Link it directly instead of creating another pull request.'
  })
  expect(fetchHostedReviewForBranch).not.toHaveBeenCalled()
  expect(setRightSidebarTab).not.toHaveBeenCalled()
  expect(warningToast).toHaveBeenCalledTimes(1)

  warningToast.mockReset()
  const checks = renderHook(() =>
    useChecksPanelCreatedReview({
      activeWorktree: null,
      activeWorktreeId: 'wt-1',
      branch: 'feature',
      fallbackGitHubPRNumber: null,
      fetchGitLabDetails: vi.fn(async () => {}),
      fetchHostedReviewForBranch,
      linkedAzureDevOpsPR: null,
      linkedBitbucketPR: null,
      linkedGiteaPR: null,
      linkedGitLabMR: null,
      linkedPR: null,
      refreshLinkedGitHubPullRequest: vi.fn(async () => {}),
      repo,
      setRightSidebarOpen: vi.fn(),
      setRightSidebarTab,
      updateWorktreeMeta
    })
  )

  const checksOutcome = await checks.result.current(created, true)
  expect(checksOutcome).toEqual(scOutcome)
  expect(fetchHostedReviewForBranch).not.toHaveBeenCalled()
  expect(setRightSidebarTab).not.toHaveBeenCalled()
  expect(warningToast).toHaveBeenCalledTimes(1)
})
