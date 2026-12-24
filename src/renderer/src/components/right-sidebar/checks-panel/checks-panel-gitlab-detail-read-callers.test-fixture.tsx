// The panel's real Refresh, title-save and header-mutation callers, mounted beside the GitLab
// detail read-order panel. They issue no read until a test invokes them.

import { useLayoutEffect } from 'react'
import { vi } from 'vitest'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { PRInfo } from '../../../../../shared/github/pull-requests/pull-request-types'
import { useChecksPanelManualRefresh } from './refresh/use-checks-panel-manual-refresh'
import type { ChecksPanelManualRefreshInput } from './refresh/manual-refresh-dependencies'
import { useChecksPanelEntryRefreshAndTitleActions } from './refresh/use-checks-panel-entry-refresh-and-title-actions'
import {
  fetchHostedReviewForBranch,
  noop,
  testDouble
} from './checks-panel-gitlab-detail-read-data.test-fixture'

type CommentCall = { resolve: (comments: PRComment[]) => void }
export const gitHubCommentCalls: CommentCall[] = []
export const fetchPRComments = vi.fn(
  () =>
    new Promise<PRComment[]>((resolve) => {
      gitHubCommentCalls.push({ resolve })
    })
)
// The click's own PR lookup answers with the PR the test names (a linked or suppressed one).
export const gitHubLookup: { pr: PRInfo | null } = { pr: null }
export const fetchPRForBranch = vi.fn(async () => gitHubLookup.pr)

export function resetCallerFixture(): void {
  gitHubCommentCalls.length = 0
  gitHubLookup.pr = null
  fetchPRComments.mockClear()
  fetchPRForBranch.mockClear()
}

type Callers = {
  handleRefresh: () => Promise<void>
  refreshHostedReviewAfterMutation: () => Promise<void>
  handleSaveTitle: () => Promise<void>
}
export let callers: Callers

/** The panel model plus what only these callers read; `ownerTarget: null` skips the pre-refresh git
 *  status read, which these tests don't exercise. */
export function Callers({
  model,
  titleDraft
}: {
  model: Record<string, unknown>
  titleDraft: string
}): null {
  const refreshModel = testDouble<ChecksPanelManualRefreshInput>({
    ...model,
    activeConnectionId: null,
    expireGitHubPRRefreshState: noop,
    fetchHostedReviewForBranch,
    fetchPRComments,
    fetchPRForBranch,
    gitStatusSnapshot: null,
    hostedReviewCreateProvider: 'github',
    ownerTarget: null,
    setEligibilityRefreshNonce: noop,
    updateWorktreeGitIdentity: noop
  })
  const { handleRefresh } = useChecksPanelManualRefresh(refreshModel)
  const { refreshHostedReviewAfterMutation, handleSaveTitle } =
    useChecksPanelEntryRefreshAndTitleActions(
      testDouble<Parameters<typeof useChecksPanelEntryRefreshAndTitleActions>[0]>({
        ...model,
        fetchHostedReviewForBranch,
        fetchPRForBranch,
        // Hidden, so the tab-entry freshness read stays out of these scenarios.
        isPanelVisible: false,
        mountedRef: { current: true },
        titleDraft,
        titleInputRef: { current: null }
      })
    )
  useLayoutEffect(() => {
    callers = { handleRefresh, refreshHostedReviewAfterMutation, handleSaveTitle }
  })
  return null
}
