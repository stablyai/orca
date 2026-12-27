import React, { useCallback } from 'react'
import { githubReviewWorkItem } from '@/lib/workspace/references/github-review-work-item'
import { appStoreActions } from '@/store/actions'
import { openChecksPanelHostedReviewUrl } from './checks-panel-hosted-review-click-routing'
import { isMacPlatform } from '../../../terminal-pane/links/terminal-link-open-hints'
import type { GitHubPRStackMapNavigationModifiers } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import { useChecksPanelReviewLinkActions } from './use-checks-panel-review-link-actions'
import { useFixChecksWithAI } from './use-fix-checks-with-ai'
import { useLinkedGitHubPullRequestRefresh } from './use-linked-github-pull-request-refresh'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelCheckAndReviewActions(
  groups: Pick<
    ChecksPanelGroups,
    | 'workspace'
    | 'panel'
    | 'checksRead'
    | 'commentsRead'
    | 'readTracking'
    | 'review'
    | 'eligibility'
    | 'activeRead'
  >
) {
  const { workspace, review } = groups
  const { activeWorktreeId, repo } = workspace
  const { activeReview } = review
  const { isFixingChecksWithAI, handleFixChecksWithAI } = useFixChecksWithAI(groups)
  const refreshLinkedGitHubPullRequest = useLinkedGitHubPullRequestRefresh(groups)

  const handleOpenPR = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (activeReview?.url) {
        // Use shared link routing for in-app settings and the Shift+Cmd/Ctrl escape hatch.
        openChecksPanelHostedReviewUrl({
          url: activeReview.url,
          event: event.nativeEvent,
          isMac: isMacPlatform(),
          worktreeId: activeWorktreeId
        })
      }
    },
    [activeReview, activeWorktreeId]
  )

  const reviewItem = githubReviewWorkItem(activeReview, repo?.id)
  const handleOpenReviewInOrca = reviewItem
    ? () =>
        appStoreActions.openTaskPage({
          taskSource: 'github',
          preselectedRepoId: reviewItem.repoId,
          openGitHubWorkItem: reviewItem
        })
    : undefined

  const handleOpenStackPR = useCallback(
    (url: string, modifiers: GitHubPRStackMapNavigationModifiers) => {
      openChecksPanelHostedReviewUrl({
        url,
        event: modifiers,
        isMac: isMacPlatform(),
        worktreeId: activeWorktreeId
      })
    },
    [activeWorktreeId]
  )

  const {
    canUnlinkReview,
    handleUnlinkReview,
    handleLinkAnotherReview,
    handleLinkSuppressedPullRequest
  } = useChecksPanelReviewLinkActions(groups, refreshLinkedGitHubPullRequest)
  return {
    canUnlinkReview,
    isFixingChecksWithAI,
    handleFixChecksWithAI,
    refreshLinkedGitHubPullRequest,
    handleOpenPR,
    handleOpenReviewInOrca,
    handleOpenStackPR,
    handleUnlinkReview,
    handleLinkAnotherReview,
    handleLinkSuppressedPullRequest
  }
}

export type ChecksPanelCheckAndReviewActionsState = ReturnType<
  typeof useChecksPanelCheckAndReviewActions
>
