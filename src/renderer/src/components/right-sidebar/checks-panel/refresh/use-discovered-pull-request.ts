import { useEffect, useRef } from 'react'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { isPositiveHostedReviewNumber } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { isGitHubPRSuppressed } from '#shared/worktree/hosted-review/github-pr-suppression'
import { appStoreActions } from '@/store/actions'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useDiscoveredPullRequest({
  workspace,
  panel,
  review,
  eligibility
}: Pick<ChecksPanelGroups, 'workspace' | 'panel' | 'review' | 'eligibility'>): void {
  const { activeWorktree, activeWorktreeId, branch, repo } = workspace
  const { isPanelVisible, panelContextKey } = panel
  const { activeReview, isFolder, linkedPR, pr, suppressedGitHubPR } = review
  const { fetchPRForBranch } = appStoreActions
  // Eligibility can discover a PR after the branch refresh cached a miss.
  const { hostedReviewCreation, isGitHubReviewContext } = eligibility
  const discoveredPR =
    hostedReviewCreation?.review?.number ??
    (review.hostedReview?.provider === 'github' ? review.hostedReview.number : null)
  const discoveryKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!isPanelVisible || isFolder) {
      discoveryKeyRef.current = null
      return
    }
    if (
      !repo ||
      !activeWorktreeId ||
      !branch ||
      pr ||
      activeReview ||
      !isGitHubReviewContext ||
      !isPositiveHostedReviewNumber(discoveredPR) ||
      (linkedPR !== null && linkedPR !== discoveredPR) ||
      isGitHubPRSuppressed({ linkedPR, suppressedGitHubPR }, discoveredPR)
    ) {
      return
    }
    const key = JSON.stringify([panelContextKey, activeWorktree?.head, discoveredPR])
    if (discoveryKeyRef.current === key) {
      return
    }
    discoveryKeyRef.current = key
    void fetchPRForBranch(repo.path, branch, {
      repoId: repo.id,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
      worktreeId: activeWorktreeId,
      linkedPRNumber: linkedPR,
      fallbackPRNumber: linkedPR === null ? discoveredPR : null,
      reason: 'active',
      force: true
    }).catch(() => null)
  }, [
    isPanelVisible,
    isFolder,
    repo,
    activeWorktreeId,
    branch,
    pr,
    activeReview,
    isGitHubReviewContext,
    discoveredPR,
    linkedPR,
    suppressedGitHubPR,
    panelContextKey,
    activeWorktree?.head,
    fetchPRForBranch
  ])
}
