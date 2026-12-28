import React, { useCallback } from 'react'
import { openChecksPanelHostedReviewUrl } from './checks-panel-hosted-review-click-routing'
import { isMacPlatform } from '../../../terminal-pane/links/terminal-link-open-hints'
import type { GitHubPRStackMapNavigationModifiers } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import type { ChecksPanelCheckAndReviewActionsInput } from './check-and-review-action-dependencies'
import { useChecksPanelReviewLinkActions } from './use-checks-panel-review-link-actions'
import { useFixChecksWithAI } from './use-fix-checks-with-ai'
import { useLinkedGitHubPullRequestRefresh } from './use-linked-github-pull-request-refresh'

export function useChecksPanelCheckAndReviewActions(model: ChecksPanelCheckAndReviewActionsInput) {
  const { activeReview, activeWorktreeId } = model
  const { isFixingChecksWithAI, handleFixChecksWithAI } = useFixChecksWithAI(model)
  const refreshLinkedGitHubPullRequest = useLinkedGitHubPullRequestRefresh(model)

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
  } = useChecksPanelReviewLinkActions(model, refreshLinkedGitHubPullRequest)
  return {
    canUnlinkReview,
    isFixingChecksWithAI,
    handleFixChecksWithAI,
    refreshLinkedGitHubPullRequest,
    handleOpenPR,
    handleOpenStackPR,
    handleUnlinkReview,
    handleLinkAnotherReview,
    handleLinkSuppressedPullRequest
  }
}

export type ChecksPanelCheckAndReviewActionsState = ReturnType<
  typeof useChecksPanelCheckAndReviewActions
>
