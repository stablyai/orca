import { useCallback, useLayoutEffect, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { toast } from 'sonner'

import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { HostedReviewProvider } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewLinkKey } from '#shared/worktree/hosted-review/hosted-review-links'
import { openGitHubPRLinkModal } from '../../hosted-review/provider-actions/github-pr-link-modal'
import { useUnlinkGitHubPullRequest } from './use-unlink-github-pull-request'
import type { ChecksPanelGroups } from '../panel/panel-groups'

type RefreshLinkedGitHubPullRequest = (linkedPRNumber: number) => Promise<void>

// GitHub unlinks through useUnlinkGitHubPullRequest, which also records the suppression.
const NON_GITHUB_REVIEW_LINK_KEY: Record<HostedReviewProvider, HostedReviewLinkKey | null> = {
  github: null,
  gitlab: 'linkedGitLabMR',
  bitbucket: 'linkedBitbucketPR',
  'azure-devops': 'linkedAzureDevOpsPR',
  gitea: 'linkedGiteaPR',
  unsupported: null
}

export function useChecksPanelReviewLinkActions(
  { workspace, review }: Pick<ChecksPanelGroups, 'workspace' | 'review'>,
  refreshLinkedGitHubPullRequest: RefreshLinkedGitHubPullRequest
) {
  const {
    activeWorktree,
    activeWorktreeId,
    branch,
    localExecutionScope,
    repo,
    repoConnectionId,
    runtimeEnvironmentId
  } = workspace
  const { fetchHostedReviewForBranch, openModal, updateWorktreeMeta } = appStoreActions
  const { activeReview, linkedPR, suppressedGitHubPR } = review
  const reviewLinkScopeKey = JSON.stringify([
    repo?.id ?? null,
    repo?.path ?? null,
    activeWorktree?.id ?? null,
    activeWorktree?.path ?? null,
    branch,
    activeWorktree?.hostId ?? null,
    repo?.executionHostId ?? null,
    repoConnectionId,
    runtimeEnvironmentId,
    localExecutionScope
  ])
  const reviewLinkScopeKeyRef = useRef(reviewLinkScopeKey)
  const reviewLinkActionGenerationRef = useRef(0)
  // Saving a link re-renders the panel, and the refresh from an older render drops its results.
  const refreshLinkedGitHubPullRequestRef = useRef(refreshLinkedGitHubPullRequest)
  useLayoutEffect(() => {
    reviewLinkScopeKeyRef.current = reviewLinkScopeKey
    refreshLinkedGitHubPullRequestRef.current = refreshLinkedGitHubPullRequest
  }, [refreshLinkedGitHubPullRequest, reviewLinkScopeKey])

  const unlinkGitHubPullRequest = useUnlinkGitHubPullRequest({
    activeReview,
    activeWorktree,
    activeWorktreeId,
    linkedPR,
    updateWorktreeMeta
  })

  const unlinkKey = activeReview ? NON_GITHUB_REVIEW_LINK_KEY[activeReview.provider] : null
  const canUnlinkReview =
    activeReview?.provider === 'github' ||
    (unlinkKey !== null && activeWorktree?.[unlinkKey] != null)

  const handleUnlinkReview = useCallback(async () => {
    if (!activeWorktreeId || !activeWorktree || !activeReview) {
      return
    }
    reviewLinkActionGenerationRef.current += 1
    if (activeReview.provider === 'github') {
      await unlinkGitHubPullRequest()
      return
    }
    if (unlinkKey === null || activeWorktree[unlinkKey] == null) {
      return
    }
    const result = await updateWorktreeMeta(
      activeWorktreeId,
      { [unlinkKey]: null },
      { executionHostId: activeWorktree.hostId }
    )
    if (!result.ok) {
      toast.error(result.error)
    }
  }, [
    activeReview,
    activeWorktree,
    activeWorktreeId,
    unlinkGitHubPullRequest,
    unlinkKey,
    updateWorktreeMeta
  ])

  const openLinkPullRequestModal = useCallback(
    (currentPR: number) => {
      if (!activeWorktreeId || !activeWorktree) {
        return
      }
      const openedScopeKey = reviewLinkScopeKey
      openGitHubPRLinkModal({
        openModal,
        worktree: activeWorktree,
        worktreeId: activeWorktreeId,
        currentPR,
        suppressHostedReviewRefresh: true,
        afterLinked: async (linkedPRNumber) => {
          const actionGeneration = reviewLinkActionGenerationRef.current + 1
          reviewLinkActionGenerationRef.current = actionGeneration
          if (
            reviewLinkScopeKeyRef.current !== openedScopeKey ||
            reviewLinkActionGenerationRef.current !== actionGeneration
          ) {
            return
          }
          await refreshLinkedGitHubPullRequestRef.current(linkedPRNumber)
        }
      })
    },
    [activeWorktree, activeWorktreeId, openModal, reviewLinkScopeKey]
  )

  const handleLinkAnotherReview = useCallback(() => {
    if (!activeWorktreeId || !activeWorktree || !activeReview || !repo || !branch) {
      return
    }
    if (activeReview.provider === 'github') {
      openLinkPullRequestModal(activeWorktree.linkedPR ?? activeReview.number)
      return
    }
    const openedScopeKey = reviewLinkScopeKey
    openModal('edit-meta', {
      worktreeId: activeWorktreeId,
      // Pin the dialog owner because workspace IDs can repeat across hosts.
      repoId: activeWorktree.repoId,
      executionHostId: activeWorktree.hostId,
      currentDisplayName: activeWorktree.displayName,
      currentIssue: activeWorktree.linkedIssue,
      reviewProvider: 'gitlab',
      currentReview: activeWorktree.linkedGitLabMR ?? activeReview.number,
      currentComment: activeWorktree.comment,
      focus: 'pr',
      suppressHostedReviewRefresh: true,
      afterSave: async () => {
        const actionGeneration = reviewLinkActionGenerationRef.current + 1
        reviewLinkActionGenerationRef.current = actionGeneration
        const isActionCurrent = (): boolean =>
          reviewLinkScopeKeyRef.current === openedScopeKey &&
          reviewLinkActionGenerationRef.current === actionGeneration
        if (!isActionCurrent()) {
          return
        }
        const repoOwnerExecutionHostId = getRepoExecutionHostId(repo)
        const saved = appStoreActions.getKnownWorktreeById(
          activeWorktreeId,
          repoOwnerExecutionHostId
        )
        if (!saved || (saved.linkedGitLabMR ?? null) === (activeWorktree.linkedGitLabMR ?? null)) {
          return
        }
        await fetchHostedReviewForBranch(repo.path, branch, {
          repoId: repo.id,
          repoOwnerExecutionHostId,
          linkedGitHubPR: saved.linkedPR ?? null,
          linkedGitLabMR: saved.linkedGitLabMR ?? null,
          linkedBitbucketPR: saved.linkedBitbucketPR ?? null,
          linkedAzureDevOpsPR: saved.linkedAzureDevOpsPR ?? null,
          linkedGiteaPR: saved.linkedGiteaPR ?? null,
          force: true
        })
      }
    })
  }, [
    activeReview,
    activeWorktree,
    activeWorktreeId,
    branch,
    fetchHostedReviewForBranch,
    openModal,
    openLinkPullRequestModal,
    repo,
    reviewLinkScopeKey
  ])

  const handleLinkSuppressedPullRequest = useCallback(() => {
    if (linkedPR !== null || typeof suppressedGitHubPR !== 'number') {
      return
    }
    openLinkPullRequestModal(suppressedGitHubPR)
  }, [linkedPR, openLinkPullRequestModal, suppressedGitHubPR])

  return {
    canUnlinkReview,
    handleUnlinkReview,
    handleLinkAnotherReview,
    handleLinkSuppressedPullRequest
  }
}
