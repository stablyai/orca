// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type * as AppHttpLinkOpen from '@/lib/browser/navigation/app-http-link-open'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useChecksPanelCreatedReview } from '../../checks-panel/review-actions/use-checks-panel-created-review'
import {
  getWorktreeOperationStore,
  setCreatePrIntentNotice
} from '../panel/worktree-operation-store'
import { useSourceControlHostedReviewCreated } from './use-hosted-review-created'

const { warningToast, openAppHttpLink } = vi.hoisted(() => ({
  warningToast: vi.fn(),
  openAppHttpLink: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { warning: warningToast, success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/browser/navigation/app-http-link-open', async (importOriginal) => ({
  ...(await importOriginal<typeof AppHttpLinkOpen>()),
  openAppHttpLink
}))

const operationStore = getWorktreeOperationStore('wt-1', 'local', 'inst-link-save')

afterEach(() => {
  cleanup()
  setCreatePrIntentNotice(operationStore, null)
  warningToast.mockReset()
  openAppHttpLink.mockReset()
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

function expectLinkSaveFailureToast(saveError: string): void {
  expect(warningToast).toHaveBeenCalledTimes(1)
  const [message, options] = warningToast.mock.calls[0]
  expect(message).toContain('#12')
  expect(message).toContain(created.url)
  expect(options).toEqual(
    expect.objectContaining({
      description: saveError,
      action: expect.objectContaining({ onClick: expect.any(Function) })
    })
  )
  options.action.onClick()
  expect(openAppHttpLink).toHaveBeenCalledWith(created.url, { worktreeId: 'wt-1' })
}

it('reports workspace link save failure instead of refreshing an unsaved GitCode PR', async () => {
  const fetchHostedReviewForBranch = vi.fn(async () => null)
  const setRightSidebarTab = vi.fn()
  const saveError = 'Host unreachable'
  const updateWorktreeMeta = vi.fn(async () => ({ ok: false as const, error: saveError }))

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
      operationStore,
      refreshActiveGitStatusAfterMutation: vi.fn(async () => {}),
      setRightSidebarOpen: vi.fn(),
      setRightSidebarTab,
      updateWorktreeMeta
    })
  )

  const scOutcome = await sc.result.current.handlePullRequestCreated(created)
  expect(scOutcome.ok).toBe(false)
  if (!scOutcome.ok) {
    expect(scOutcome.error).toContain('#12')
    expect(scOutcome.error).toContain(created.url)
  }
  expect(operationStore.getState().createPrIntentNotice).toEqual({
    tone: 'destructive',
    message: expect.stringContaining(created.url)
  })
  expect(fetchHostedReviewForBranch).not.toHaveBeenCalled()
  expect(setRightSidebarTab).not.toHaveBeenCalled()
  expectLinkSaveFailureToast(saveError)

  warningToast.mockReset()
  openAppHttpLink.mockReset()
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
  expectLinkSaveFailureToast(saveError)
})
