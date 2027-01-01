import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import React, { useCallback, useEffect, useRef } from 'react'
import { useDiscoveredPullRequest } from './use-discovered-pull-request'
import { ENTRY_REFRESH_GRACE_MS, shouldEntryRefresh } from './checks-entry-refresh'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { toast } from 'sonner'
import { watchPostWriteCardFreshness, watchPostWritePrFreshness } from './post-write-read-freshness'

import { translate } from '@/i18n/i18n'
import { updateGitHubHostedReviewTitle } from '../../hosted-review/provider-actions/hosted-review-github-actions'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelEntryRefreshAndTitleActions({
  workspace,
  panel,
  readTracking,
  title,
  review,
  eligibility,
  polling,
  reviewData
}: Pick<
  ChecksPanelGroups,
  | 'workspace'
  | 'panel'
  | 'readTracking'
  | 'title'
  | 'review'
  | 'eligibility'
  | 'polling'
  | 'reviewData'
>) {
  const { activeWorktree, activeWorktreeId, branch, repo } = workspace
  const { isPanelVisible, mountedRef, panelContextKey, panelContextKeyRef } = panel
  const { pollIntervalRef, prevChecksRef } = readTracking
  const {
    setEditingTitle,
    setTitleDraft,
    setTitleSaving,
    titleDraft,
    titleInputFocusTimerRef,
    titleInputRef
  } = title
  const { enqueueGitHubPRRefresh, fetchHostedReviewForBranch, fetchPRForBranch } = appStoreActions
  const {
    activeGitLabReview,
    activeReview,
    clearTitleInputFocusTimer,
    fallbackGitHubPRNumber,
    hostedReviewCacheKey,
    isFolder,
    isGitLabReviewContext,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    linkedPR,
    pr,
    prCacheKey,
    prNumber
  } = review
  const {
    checksFetchedAt,
    commentsFetchedAt,
    isGitHubPRCacheTarget,
    isGitHubProviderEligible,
    prFetchedAt
  } = eligibility
  const { fetchChecks, fetchGitLabDetails } = polling
  const { fetchComments } = reviewData
  const handleEntryRefresh = useCallback(
    (options: { refreshChecks: boolean; refreshComments: boolean }) => {
      if (!repo || !branch || !activeWorktreeId) {
        return
      }
      // Tab entry is automatic: preserve rate-limit guards and force only panes already known stale.
      if (isGitLabReviewContext) {
        void fetchHostedReviewForBranch(repo.path, branch, {
          force: true,
          repoId: repo.id,
          repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
          linkedGitHubPR: linkedPR,
          fallbackGitHubPR: fallbackGitHubPRNumber,
          currentHeadOid: activeWorktree?.head ?? null,
          linkedGitLabMR,
          linkedBitbucketPR,
          linkedAzureDevOpsPR,
          linkedGiteaPR
        })
        // Tab entry is automatic, so it never starts a stopped WSL distro; Refresh does.
        if (activeGitLabReview) {
          void fetchGitLabDetails({ background: true })
        }
        return
      }
      enqueueGitHubPRRefresh(activeWorktreeId, 'active', 80)
      if (options.refreshChecks) {
        void fetchChecks({ force: true })
      }
      if (options.refreshComments) {
        void fetchComments({ force: true })
      }
    },
    [
      activeGitLabReview,
      activeWorktree?.head,
      activeWorktreeId,
      branch,
      enqueueGitHubPRRefresh,
      fallbackGitHubPRNumber,
      fetchChecks,
      fetchComments,
      fetchGitLabDetails,
      fetchHostedReviewForBranch,
      isGitLabReviewContext,
      linkedAzureDevOpsPR,
      linkedBitbucketPR,
      linkedGiteaPR,
      linkedGitLabMR,
      linkedPR,
      repo
    ]
  )

  // Check freshness on tab entry to catch external changes before TTL expiry.
  const entryKey =
    isPanelVisible &&
    repo &&
    !isFolder &&
    branch &&
    (isGitLabReviewContext || isGitHubProviderEligible)
      ? `${activeWorktreeId ?? ''}::${activeGitLabReview ? hostedReviewCacheKey : prCacheKey}`
      : ''
  const lastEntryKeyRef = useRef<string>('')
  useEffect(() => {
    if (!entryKey) {
      // Reset on hide so closing/reopening the same PR still reevaluates freshness.
      lastEntryKeyRef.current = ''
      return
    }
    if (lastEntryKeyRef.current === entryKey) {
      return
    }
    lastEntryKeyRef.current = entryKey

    const now = Date.now()
    let reviewFetchedAt = prFetchedAt
    if (isGitLabReviewContext) {
      const card = useAppStore.getState().hostedReviewCache[hostedReviewCacheKey]
      reviewFetchedAt =
        activeGitLabReview &&
        card?.data === activeGitLabReview &&
        !card.stale &&
        (linkedGitLabMR === null || linkedGitLabMR === activeGitLabReview.number)
          ? card.fetchedAt
          : undefined
    }
    const detailNumber = !isGitLabReviewContext && isGitHubPRCacheTarget ? prNumber : null
    const stale = shouldEntryRefresh({
      prFetchedAt: reviewFetchedAt,
      checksFetchedAt,
      commentsFetchedAt,
      prNumber: detailNumber,
      now,
      graceMs: ENTRY_REFRESH_GRACE_MS
    })
    if (!stale) {
      return
    }
    const cutoff = now - ENTRY_REFRESH_GRACE_MS
    const refreshChecks =
      detailNumber !== null && (checksFetchedAt === undefined || checksFetchedAt < cutoff)
    const refreshComments =
      detailNumber !== null && (commentsFetchedAt === undefined || commentsFetchedAt < cutoff)

    // Reset the previous PR's backoff so this forced fetch establishes its own baseline.
    pollIntervalRef.current = 30_000
    prevChecksRef.current = ''
    handleEntryRefresh({ refreshChecks, refreshComments })
  }, [
    entryKey,
    activeGitLabReview,
    hostedReviewCacheKey,
    isGitHubPRCacheTarget,
    isGitLabReviewContext,
    linkedGitLabMR,
    prFetchedAt,
    checksFetchedAt,
    commentsFetchedAt,
    prNumber,
    handleEntryRefresh,
    pollIntervalRef,
    prevChecksRef
  ])

  useDiscoveredPullRequest({ workspace, panel, review, eligibility })

  // Resolves false when the post-write read failed or returned stale cache data, so a caller can retry the read alone.
  const refreshHostedReviewAfterMutation = useCallback(async (): Promise<boolean> => {
    if (!repo || !branch) {
      return false
    }
    let read = true
    const failedRead = () => {
      read = false
      return null
    }
    // The read must start after the write rather than join an older poll; its failure is not the write's.
    // Details read the panel's live model, so a write that settles after a repo/link switch must not reuse its MR number.
    const requestContextKey = panelContextKey
    const isRequestCurrent = (): boolean => panelContextKeyRef.current === requestContextKey
    if (activeReview?.provider === 'gitlab') {
      const isCardFresh = watchPostWriteCardFreshness(hostedReviewCacheKey)
      const refreshedReview = await refreshHostedReviewCard(fetchHostedReviewForBranch, {
        repoPath: repo.path,
        repoId: repo.id,
        repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
        branch,
        currentHeadOid: activeWorktree?.head ?? null,
        userRefresh: true,
        linkedGitHubPR: linkedPR,
        fallbackGitHubPR: fallbackGitHubPRNumber,
        linkedGitLabMR,
        linkedBitbucketPR,
        linkedAzureDevOpsPR,
        linkedGiteaPR
      }).catch(failedRead)
      const cardConfirmed = read && isCardFresh()
      const refreshedGitLabReview =
        refreshedReview?.provider === 'gitlab' ? refreshedReview : activeGitLabReview
      if (refreshedGitLabReview) {
        await fetchGitLabDetails({
          mrNumberOverride: refreshedGitLabReview.number,
          headShaOverride: refreshedGitLabReview.headSha,
          projectRefOverride: refreshedGitLabReview.gitlabProject,
          // Why: not commitAsCurrent — an old or fallback MR must not claim the review the panel now shows; the
          // result-key check lets details land only on the selected review, and a new selection loads its own.
          isRequestCurrent
        })
      }
      return cardConfirmed
    }
    const isPrFresh = watchPostWritePrFreshness(prCacheKey)
    const refreshedPR = await fetchPRForBranch(repo.path, branch, {
      force: true,
      repoId: repo.id,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
      worktreeId: activeWorktreeId ?? undefined,
      linkedPRNumber: linkedPR,
      fallbackPRNumber: fallbackGitHubPRNumber,
      userRefresh: true
    })
    const isCardFresh = watchPostWriteCardFreshness(hostedReviewCacheKey)
    await refreshHostedReviewCard(fetchHostedReviewForBranch, {
      repoPath: repo.path,
      repoId: repo.id,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
      branch,
      currentHeadOid: activeWorktree?.head ?? null,
      userRefresh: true,
      linkedGitHubPR: linkedPR,
      fallbackGitHubPR: refreshedPR?.number ?? fallbackGitHubPRNumber,
      linkedGitLabMR,
      linkedBitbucketPR,
      linkedAzureDevOpsPR,
      linkedGiteaPR
    }).catch(failedRead)
    return read && isPrFresh() && isCardFresh()
  }, [
    activeGitLabReview,
    activeReview?.provider,
    activeWorktree?.head,
    activeWorktreeId,
    branch,
    fallbackGitHubPRNumber,
    fetchGitLabDetails,
    fetchHostedReviewForBranch,
    fetchPRForBranch,
    hostedReviewCacheKey,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    linkedPR,
    panelContextKey,
    panelContextKeyRef,
    prCacheKey,
    repo
  ])

  const handleStartEdit = useCallback(() => {
    if (!activeReview) {
      return
    }
    setTitleDraft(activeReview.title)
    setEditingTitle(true)
    clearTitleInputFocusTimer()
    titleInputFocusTimerRef.current = setTimeout(() => {
      titleInputFocusTimerRef.current = null
      titleInputRef.current?.focus()
    }, 0)
  }, [
    activeReview,
    clearTitleInputFocusTimer,
    setEditingTitle,
    titleInputFocusTimerRef,
    setTitleDraft,
    titleInputRef
  ])

  const handleCancelEdit = useCallback(() => {
    clearTitleInputFocusTimer()
    setEditingTitle(false)
    setTitleDraft('')
  }, [clearTitleInputFocusTimer, setEditingTitle, setTitleDraft])

  const handleSaveTitle = useCallback(async () => {
    const nextTitle = titleDraft.trim()
    if (!repo || !activeReview || !nextTitle || nextTitle === activeReview.title) {
      clearTitleInputFocusTimer()
      setEditingTitle(false)
      return
    }
    const failedMessage = translate(
      'taskProviders.linear.titleUpdateFailed',
      'Failed to update title'
    )
    const requestContextKey = panelContextKey
    let saved = false
    setTitleSaving(true)
    try {
      if (activeReview.provider === 'gitlab') {
        const selector = {
          repoPath: repo.path,
          repoId: repo.id,
          repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree)
        }
        const result = await gitLabApiFor(selector).updateMR({
          ...selector,
          iid: activeReview.number,
          projectRef: activeReview.gitlabProject,
          updates: { title: nextTitle }
        })
        saved = result.ok
        if (!result.ok) {
          toast.error(codeHostErrorText(result))
        }
      } else {
        saved =
          pr !== null &&
          (await updateGitHubHostedReviewTitle({
            repo,
            prNumber: pr.number,
            title: nextTitle,
            prRepo: pr.prRepo ?? null
          }))
        if (!saved) {
          toast.error(failedMessage)
        }
      }
    } catch {
      toast.error(failedMessage)
    } finally {
      clearTitleInputFocusTimer()
      // Why: the panel may show another review by now, whose own edit must stay open.
      if (mountedRef.current && panelContextKeyRef.current === requestContextKey) {
        setTitleSaving(false)
        if (saved) {
          setEditingTitle(false)
        }
      }
      await refreshHostedReviewAfterMutation().catch(() => {})
    }
  }, [
    activeReview,
    activeWorktree,
    repo,
    pr,
    titleDraft,
    refreshHostedReviewAfterMutation,
    clearTitleInputFocusTimer,
    mountedRef,
    panelContextKey,
    panelContextKeyRef,
    setEditingTitle,
    setTitleSaving
  ])

  const handleTitleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        void handleSaveTitle()
      } else if (e.key === 'Escape') {
        handleCancelEdit()
      }
    },
    [handleSaveTitle, handleCancelEdit]
  )
  return {
    refreshHostedReviewAfterMutation,
    handleStartEdit,
    handleCancelEdit,
    handleSaveTitle,
    handleTitleKeyDown
  }
}

export type ChecksPanelEntryRefreshAndTitleActionsState = ReturnType<
  typeof useChecksPanelEntryRefreshAndTitleActions
>
