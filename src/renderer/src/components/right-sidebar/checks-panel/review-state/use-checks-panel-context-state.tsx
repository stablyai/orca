import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNow } from '@/lib/window-activity/use-now'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { isStaleMergedGitHubReviewForHead } from '@/store/slices/hosted-review/hosted-review-cache-state'
import { selectReviewCacheEntry } from '../../source-control/review/review-cache-entry-selection'
import { selectChecksPanelReview } from './checks-panel-review'
import type { HostedReviewInfo as ChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { isGitLabChecksPanelReview } from '../review-data/gitlab-review-client'
import { clearPendingPRCommentAiAck } from '../comments/pr-comments-ai-launch-ack'
import {
  buildGitHubPRRefreshStateClearToken,
  getGitHubPRRefreshStateExpiryAt
} from '@/store/github/refresh/pr-refresh-state'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import { recordChecksPanelPRRefreshBreadcrumb } from '../refresh/checks-panel-pr-refresh-breadcrumb'
import { isChecksPanelHardRefreshErrorType } from '../review-actions/checks-panel-review-creation'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { isChecksPanelPushTargetOnlyContextChange } from '../refresh/checks-panel-git-status-snapshot'
import {
  buildGitLabDetailReadOwnerKey,
  createGitLabDetailReadOwner,
  keepsGitLabDetailStateOnPushTargetOnlyChange
} from '../refresh/gitlab-detail-read-owner'

type ChecksPanelContextStateInput = Pick<
  ChecksPanelControllerState,
  | 'activeWorktree'
  | 'activeWorktreeId'
  | 'branch'
  | 'claimedCommentResolutionRef'
  | 'commentResolutionLaunchAcceptedRef'
  | 'conflictSummaryRefreshKeyRef'
  | 'createPrInFlightRef'
  | 'localExecutionScope'
  | 'ownerCopyHostId'
  | 'panelContextKey'
  | 'panelContextKeyRef'
  | 'pendingCommentResolutionRef'
  | 'pollIntervalRef'
  | 'prevChecksRef'
  | 'refreshContextKeyRef'
  | 'refreshInFlightRef'
  | 'refreshRequestKeyRef'
  | 'repo'
  | 'runtimeEnvironmentId'
  | 'settings'
  | 'setAgentComposerState'
  | 'setChecksLoading'
  | 'setCommentResolutionAckBusyNow'
  | 'setCommentsLoading'
  | 'setConflictDetailsRefreshing'
  | 'setCreatePrError'
  | 'setEditingTitle'
  | 'setEmptyRefreshing'
  | 'setGitStatusProbeErrorContextKey'
  | 'setGitStatusRefreshNonce'
  | 'setGitStatusSnapshot'
  | 'setHardRefreshError'
  | 'setHostedReviewCreationSnapshot'
  | 'setIsCreatingPr'
  | 'setIsPublishingBranch'
  | 'setIsRefreshing'
  | 'setTitleDraft'
  | 'setTitleSaving'
  | 'titleInputFocusTimerRef'
  | 'gitStatusSnapshotRetryTimerRef'
>

export function useChecksPanelContextState(model: ChecksPanelContextStateInput) {
  const {
    activeWorktree,
    activeWorktreeId,
    branch,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    conflictSummaryRefreshKeyRef,
    createPrInFlightRef,
    localExecutionScope,
    ownerCopyHostId,
    panelContextKey,
    panelContextKeyRef,
    pendingCommentResolutionRef,
    pollIntervalRef,
    prevChecksRef,
    refreshContextKeyRef,
    refreshInFlightRef,
    refreshRequestKeyRef,
    repo,
    runtimeEnvironmentId,
    settings,
    setAgentComposerState,
    setChecksLoading,
    setCommentResolutionAckBusyNow,
    setCommentsLoading,
    setConflictDetailsRefreshing,
    setCreatePrError,
    setEditingTitle,
    setEmptyRefreshing,
    setGitStatusProbeErrorContextKey,
    setGitStatusRefreshNonce,
    setGitStatusSnapshot,
    setHardRefreshError,
    setHostedReviewCreationSnapshot,
    setIsCreatingPr,
    setIsPublishingBranch,
    setIsRefreshing,
    setTitleDraft,
    setTitleSaving,
    titleInputFocusTimerRef,
    gitStatusSnapshotRetryTimerRef
  } = model
  const clearTitleInputFocusTimer = useCallback((): void => {
    if (titleInputFocusTimerRef.current !== null) {
      clearTimeout(titleInputFocusTimerRef.current)
      titleInputFocusTimerRef.current = null
    }
  }, [titleInputFocusTimerRef])

  const setChecksPanelContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) {
        clearTitleInputFocusTimer()
      }
    },
    [clearTitleInputFocusTimer]
  )

  // Reset during render for the same paint; key-based remounting caused Windows IPC storms.
  const [prevPanelContextKey, setPrevPanelContextKey] = useState(panelContextKey)
  const [prRefreshStateNow, setPrRefreshStateNow] = useState(() => Date.now())
  // Eligibility expires on wall time; tick separately from PR timers while this mounted panel is open.
  const panelClockNow = useNow(30_000)
  const panelContextChanged = panelContextKey !== prevPanelContextKey
  if (panelContextChanged) {
    setPrevPanelContextKey(panelContextKey)
    setEditingTitle(false)
    setTitleDraft('')
    setTitleSaving(false)
    clearTitleInputFocusTimer()
    // Section loading, backoff and signature reset below, once the GitLab read owner is known.
    setIsRefreshing(false)
    setEmptyRefreshing(false)
    setConflictDetailsRefreshing(false)
    createPrInFlightRef.current = null
    setIsCreatingPr(false)
    setCreatePrError(null)
    setIsPublishingBranch(false)
    setAgentComposerState(null)
    // Accepted launches retain their snapshot; clear only unaccepted queues, with ref writes deferred to the context effect.
    if (!commentResolutionLaunchAcceptedRef.current) {
      setCommentResolutionAckBusyNow(false)
      clearPendingPRCommentAiAck()
    }
    setHostedReviewCreationSnapshot(null)
    setHardRefreshError(null)
    setGitStatusSnapshot(null)
    setGitStatusProbeErrorContextKey(null)
    setGitStatusRefreshNonce((value) => value + 1)
    conflictSummaryRefreshKeyRef.current = null
    refreshInFlightRef.current = false
    refreshRequestKeyRef.current = null
    if (gitStatusSnapshotRetryTimerRef.current) {
      clearTimeout(gitStatusSnapshotRetryTimerRef.current)
      gitStatusSnapshotRetryTimerRef.current = null
    }
  }

  const isFolder = repo ? isFolderRepo(repo) : false
  const prCacheKey =
    repo && branch
      ? getGitHubPRCacheKey(
          repo.path,
          repo.id,
          branch,
          settings,
          repo.connectionId,
          repo.executionHostId,
          true
        )
      : ''
  const hostedReviewCacheKey =
    repo && branch
      ? getHostedReviewCacheKey(
          repo.path,
          branch,
          settings,
          repo.id,
          repo.connectionId,
          repo.executionHostId,
          true
        )
      : ''
  const refreshContextKey = `${activeWorktreeId ?? ''}::${prCacheKey}::${branch}`
  if (refreshContextKey !== refreshContextKeyRef.current) {
    refreshContextKeyRef.current = refreshContextKey
    refreshRequestKeyRef.current = null
  }
  // Background refresh replaces the whole cache map; subscribe only to this repo/branch entry.
  const prCacheEntry = useAppStoreKey('prCache', (prCache) =>
    selectReviewCacheEntry(prCache, prCacheKey || null)
  )
  const pr: PRInfo | null = isStaleMergedGitHubReviewForHead(prCacheEntry, activeWorktree?.head)
    ? null
    : (prCacheEntry?.data ?? null)
  const prCachedHasPR = prCacheEntry ? pr !== null : null
  const hostedReviewEntryData = useAppStoreKey('hostedReviewCache', (hostedReviewCache) =>
    hostedReviewCacheKey ? (hostedReviewCache[hostedReviewCacheKey]?.data ?? null) : null
  )
  // A merged review cached before HEAD moved is not this branch's review; it would block Create as "already exists".
  const hostedReview = isStaleMergedGitHubReviewForHead(
    { data: hostedReviewEntryData },
    activeWorktree?.head
  )
    ? null
    : hostedReviewEntryData
  const linkedReviewNumber =
    activeWorktree?.linkedPR ??
    activeWorktree?.linkedGitLabMR ??
    activeWorktree?.linkedBitbucketPR ??
    activeWorktree?.linkedAzureDevOpsPR ??
    activeWorktree?.linkedGiteaPR ??
    null
  // Branch lookup loses fork/deleted-head PRs; prefer known review numbers from metadata/cache.
  const linkedPR = activeWorktree?.linkedPR ?? null
  const suppressedGitHubPR = activeWorktree?.suppressedGitHubPR ?? null
  const fallbackGitHubPRNumber = linkedPR == null ? (pr?.number ?? null) : null
  const linkedGitLabMR = activeWorktree?.linkedGitLabMR ?? null
  const linkedBitbucketPR = activeWorktree?.linkedBitbucketPR ?? null
  const linkedAzureDevOpsPR = activeWorktree?.linkedAzureDevOpsPR ?? null
  const linkedGiteaPR = activeWorktree?.linkedGiteaPR ?? null
  const activeReview: ChecksPanelReview | null = selectChecksPanelReview({
    hostedReview,
    pr,
    linkedPR,
    suppressedGitHubPR,
    linkedGitLabMR,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR
  })
  const activeGitLabReview = isGitLabChecksPanelReview(activeReview) ? activeReview : null
  const isGitLabReviewContext = Boolean(activeGitLabReview || linkedGitLabMR !== null)
  // The committed GitLab detail read owner; only layout effects and read callbacks touch it.
  const gitLabDetailReadOwnerRef = useRef(createGitLabDetailReadOwner())
  const gitLabDetailReadOwnerKey = buildGitLabDetailReadOwnerKey({
    repoId: repo?.id,
    repoPath: repo?.path,
    repoExecutionHostId: repo?.executionHostId,
    repoConnectionId: repo?.connectionId,
    worktreeId: activeWorktreeId,
    worktreeHostId: activeWorktree?.hostId,
    worktreeRuntimeOwnerEnvironmentId: activeWorktree?.runtimeOwnerEnvironmentId,
    copyHostId: ownerCopyHostId,
    runtimeEnvironmentId,
    localExecutionScope,
    branch,
    hostedReviewCacheKey,
    review: activeReview
  })
  const [prevGitLabDetailReadOwnerKey, setPrevGitLabDetailReadOwnerKey] =
    useState(gitLabDetailReadOwnerKey)
  if (gitLabDetailReadOwnerKey !== prevGitLabDetailReadOwnerKey) {
    setPrevGitLabDetailReadOwnerKey(gitLabDetailReadOwnerKey)
  }
  // Owner key of the GitLab detail read that holds both loading flags; set and cleared by that read
  // (or by its owner's replacement), so GitHub or other loading is never mistaken for it.
  const [gitLabDetailLoadingOwnerKey, setGitLabDetailLoadingOwnerKey] = useState<string | null>(
    null
  )
  if (
    panelContextChanged &&
    // Each section's own read owner resets its results when its read inputs change (checks timer,
    // comments effect). A push-target-only change under the same GitLab read owner also keeps that
    // owner's loading, backoff and signature: no new read would settle a reset.
    !(
      isChecksPanelPushTargetOnlyContextChange(prevPanelContextKey, panelContextKey) &&
      keepsGitLabDetailStateOnPushTargetOnlyChange({
        previousOwnerKey: prevGitLabDetailReadOwnerKey,
        ownerKey: gitLabDetailReadOwnerKey,
        gitLabSelected: activeGitLabReview !== null,
        noReviewSelected: activeReview === null,
        loadingOwnerKey: gitLabDetailLoadingOwnerKey
      })
    )
  ) {
    setChecksLoading(false)
    setCommentsLoading(false)
    setGitLabDetailLoadingOwnerKey(null)
    pollIntervalRef.current = 30_000
    prevChecksRef.current = ''
  }
  const activeConflictReview = activeReview?.mergeable === 'CONFLICTING' ? activeReview : null
  const prRefreshState = useAppStore((s) =>
    prCacheKey
      ? s.getEffectiveGitHubPRRefreshState(prCacheKey, Math.max(prRefreshStateNow, panelClockNow))
      : undefined
  )
  const rawPRRefreshState = useAppStoreKey('prRefreshStates', (prRefreshStates) =>
    prCacheKey ? prRefreshStates[prCacheKey] : undefined
  )
  const prNumber = pr?.number ?? null

  useEffect(() => {
    const expiryAt = getGitHubPRRefreshStateExpiryAt(rawPRRefreshState)
    if (!prCacheKey || expiryAt === null) {
      return
    }
    const timeout = window.setTimeout(
      () => {
        setPrRefreshStateNow(Date.now())
        const storeState = useAppStore.getState()
        const rawState = storeState.prRefreshStates[prCacheKey]
        const token = buildGitHubPRRefreshStateClearToken(
          rawState,
          storeState.prRefreshSequences,
          prCacheKey
        )
        if (!token) {
          return
        }
        // Time alone emits no Zustand updates; clear abandoned refresh UI without asserting PR absence.
        recordChecksPanelPRRefreshBreadcrumb({
          event: 'stale_cleared',
          provider: 'github',
          repoId: repo?.id,
          worktreeId: activeWorktreeId,
          branch,
          prCacheKey,
          prNumber,
          prState: pr?.state,
          prChecksStatus: pr?.checksStatus,
          refreshState: rawState
        })
        storeState.expireGitHubPRRefreshState(prCacheKey, token)
      },
      Math.max(0, expiryAt - Date.now() + 1)
    )
    return () => window.clearTimeout(timeout)
  }, [
    activeWorktreeId,
    branch,
    pr?.checksStatus,
    pr?.state,
    prCacheKey,
    prNumber,
    rawPRRefreshState,
    repo?.id
  ])

  // Clear unaccepted payload refs in the effect to keep render pure.
  useEffect(() => {
    if (commentResolutionLaunchAcceptedRef.current) {
      return
    }
    pendingCommentResolutionRef.current = null
    claimedCommentResolutionRef.current = null
  }, [
    panelContextKey,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    pendingCommentResolutionRef
  ])

  // Keep hard errors sticky across retries so Create stays blocked until qualifying eligibility clears them.
  useEffect(() => {
    const errorType = prRefreshState?.status === 'error' ? prRefreshState.errorType : undefined
    if (errorType === undefined || !isChecksPanelHardRefreshErrorType(errorType)) {
      return
    }
    const observedAt = prRefreshState?.updatedAt ?? Date.now()
    const contextKey = panelContextKeyRef.current
    setHardRefreshError((prev) => {
      if (prev && prev.contextKey === contextKey && prev.observedAt >= observedAt) {
        return prev
      }
      return { observedAt, errorType, contextKey }
    })
  }, [prRefreshState, setHardRefreshError, panelContextKeyRef])
  return {
    clearTitleInputFocusTimer,
    setChecksPanelContentRef,
    prevPanelContextKey,
    prRefreshStateNow: Math.max(prRefreshStateNow, panelClockNow),
    isFolder,
    prCacheKey,
    hostedReviewCacheKey,
    refreshContextKey,
    prCacheEntry,
    pr,
    prCachedHasPR,
    hostedReview,
    linkedReviewNumber,
    linkedPR,
    suppressedGitHubPR,
    fallbackGitHubPRNumber,
    linkedGitLabMR,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR,
    activeReview,
    activeGitLabReview,
    gitLabDetailReadOwnerKey,
    gitLabDetailReadOwnerRef,
    setGitLabDetailLoadingOwnerKey,
    isGitLabReviewContext,
    activeConflictReview,
    prRefreshState,
    rawPRRefreshState,
    prNumber
  }
}

export type ChecksPanelContextState = ReturnType<typeof useChecksPanelContextState>
