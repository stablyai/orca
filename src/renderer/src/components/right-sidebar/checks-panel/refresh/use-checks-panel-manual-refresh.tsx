import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { buildGitHubPRRefreshStateClearToken } from '@/store/github/refresh/pr-refresh-state'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitUpstreamStatus } from '@/runtime/source-control/git/runtime-git-sync-client'
import { needsUpstreamStatusFollowUp } from '../../../../../../shared/git/remotes/git-publish-target-status'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import {
  hasChecksPanelGitStatusBranchChanged,
  readChecksPanelRefreshGitIdentitySnapshot,
  shouldCommitChecksPanelGitStatusSnapshot
} from './checks-panel-git-status-snapshot'

import { checksPanelAsyncResultKey } from './checks-panel-async-result-key'
import { checksPanelReviewStableKey } from '../comments/pr-comments-ai-launch-ack'
import { loadRefreshedPullRequestDetails } from './manual-refresh-pull-request-details'
import { recordManualRefreshBreadcrumb } from './manual-refresh-breadcrumb'
import { getHostedReviewManualRefreshError } from '../../hosted-review/provider-actions/github-refresh-error-copy'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import {
  checksPanelManualRefreshProvider,
  refreshChecksPanelHostedReview,
  refreshGitHubSidebarCaches,
  refreshHostedReviewForClick,
  useChecksPanelManualRefreshFailure
} from './hosted-review-manual-refresh'
import {
  getSidebarWorkItemDetailsCacheKey,
  hasActivePullRequestSidebarDetailsSubscriber
} from '../review-data/use-pull-request-sidebar-details'
import { runWithFinally } from '@/lib/run-with-finally'
import type { ChecksPanelGroups } from '../panel/panel-groups'

// The manual Refresh is a user act: it may start a stopped WSL distro.
const MANUAL_STATUS_READ = {
  admissionTier: 'interactive',
  wakeWslDistro: true,
  bypassEffectiveUpstreamNegativeCache: true
} as const
export function useChecksPanelManualRefresh(
  groups: Pick<
    ChecksPanelGroups,
    | 'workspace'
    | 'panel'
    | 'checksRead'
    | 'commentsRead'
    | 'refreshState'
    | 'readTracking'
    | 'creation'
    | 'gitStatus'
    | 'review'
    | 'eligibility'
    | 'activeRead'
    | 'polling'
  >
) {
  const { workspace, panel, refreshState, readTracking, creation, gitStatus, review, activeRead } =
    groups
  const {
    activeConnectionId,
    activeWorktreeId,
    activeWorktreePath,
    activeWorktreePushTarget,
    branch,
    ownerCopyHostId,
    ownerTarget,
    repo
  } = workspace
  const { panelContextKey, panelContextKeyRef } = panel
  const { refreshInFlightRef, refreshRequestKeyRef, setIsRefreshing } = refreshState
  const { asyncResultKeyRef } = readTracking
  const { setEligibilityRefreshNonce } = creation
  const { gitStatusSnapshot, setGitStatusSnapshot } = gitStatus
  const { expireGitHubPRRefreshState, fetchPRForBranch, updateWorktreeGitIdentity } =
    appStoreActions
  const {
    fallbackGitHubPRNumber,
    hostedReviewCacheKey,
    isFolder,
    linkedPR,
    pr,
    prCacheKey,
    prNumber
  } = review
  const { isCurrentAsyncResult } = activeRead
  const { manualRefreshError, setManualFailure } = useChecksPanelManualRefreshFailure(
    panelContextKey,
    hostedReviewCacheKey
  )
  const handleRefresh = useCallback(async () => {
    if (!repo || !branch) {
      return
    }
    const repoOptions = { repoId: repo.id, repoOwnerExecutionHostId: getRepoExecutionHostId(repo) }
    if (refreshInFlightRef.current) {
      return
    }
    // Latch before render disables the button so double-clicks cannot duplicate Git subprocesses.
    refreshInFlightRef.current = true
    const initialRequestKey = checksPanelAsyncResultKey(
      prCacheKey,
      branch,
      prNumber,
      pr?.prRepo,
      pr?.headSha
    )
    const refreshRequestKey = `${activeWorktreeId ?? ''}::${prCacheKey}::${branch}::${Date.now()}::${Math.random()}`
    refreshRequestKeyRef.current = refreshRequestKey
    const isCurrentRequest = (): boolean =>
      refreshRequestKeyRef.current === refreshRequestKey &&
      panelContextKeyRef.current === panelContextKey
    const refreshStartedAt = Date.now()
    const refreshProvider = checksPanelManualRefreshProvider(groups)
    let refreshOutcome = 'started'
    setIsRefreshing(true)
    recordManualRefreshBreadcrumb(groups, repo.id, refreshProvider, { event: 'start' })
    await runWithFinally(
      async () => {
        try {
          if (activeWorktreeId && activeWorktreePath && !isFolder && ownerTarget) {
            // Why one resolution: a same-path twin must not get this copy's transport, SSH target or answer.
            const copy = resolveWorktreeGitCopyNow(activeWorktreeId, ownerCopyHostId)
            const ownerHostId = copy?.hostId ?? null
            const snapshotIdentity = readChecksPanelRefreshGitIdentitySnapshot({
              snapshot: gitStatusSnapshot,
              contextKey: panelContextKey,
              currentBranch: branch
            })
            if (snapshotIdentity.kind === 'changed') {
              updateWorktreeGitIdentity(
                activeWorktreeId,
                { head: snapshotIdentity.head, branch: snapshotIdentity.branch },
                ownerHostId
              )
              // A discovered terminal branch switch must restart branch-keyed effects rather than refresh old PR data.
              refreshOutcome = 'branch-changed'
              return
            }
            try {
              const statusContext = {
                target: copy?.transport ?? ownerTarget,
                worktreeId: activeWorktreeId,
                worktreePath: activeWorktreePath,
                connectionId: copy ? copy.connectionId : (activeConnectionId ?? undefined)
              }
              const status = await getRuntimeGitStatus(statusContext, MANUAL_STATUS_READ)
              const observedBranch = status.branch ?? (status.head ? null : undefined)
              updateWorktreeGitIdentity(
                activeWorktreeId,
                { head: status.head, branch: observedBranch },
                ownerHostId
              )
              if (
                observedBranch !== undefined &&
                hasChecksPanelGitStatusBranchChanged({
                  observedBranch,
                  currentBranch: branch
                })
              ) {
                // A discovered terminal branch switch must restart branch-keyed effects rather than refresh old PR data.
                refreshOutcome = 'branch-changed'
                return
              }
              let freshRemoteStatus = status.upstreamStatus
              if (
                needsUpstreamStatusFollowUp(freshRemoteStatus, activeWorktreePushTarget, 'exact')
              ) {
                freshRemoteStatus = await getRuntimeGitUpstreamStatus(
                  statusContext,
                  activeWorktreePushTarget ?? undefined
                )
              }
              if (
                isCurrentRequest() &&
                shouldCommitChecksPanelGitStatusSnapshot(
                  panelContextKeyRef.current,
                  panelContextKey
                )
              ) {
                // Reuse this click's status read to refresh Publish/Create eligibility.
                setGitStatusSnapshot({
                  contextKey: panelContextKey,
                  hasUncommittedChanges: status.entries.length > 0,
                  remoteStatus: freshRemoteStatus,
                  gitIdentity: { head: status.head, branch: observedBranch }
                })
              }
            } catch (error) {
              console.warn('[ChecksPanel] pre-refresh git identity refresh failed', error)
            }
          }
          if (refreshProvider !== 'github') {
            refreshOutcome = await refreshChecksPanelHostedReview(
              groups,
              refreshProvider,
              isCurrentRequest
            )
            return
          }
          const refreshStoreState = useAppStore.getState()
          const startedPRRefreshToken = buildGitHubPRRefreshStateClearToken(
            refreshStoreState.prRefreshStates[prCacheKey],
            refreshStoreState.prRefreshSequences,
            prCacheKey
          )
          const refreshedPR: PRInfo | null = await runWithFinally(
            () =>
              fetchPRForBranch(repo.path, branch, {
                force: true,
                ...repoOptions,
                worktreeId: activeWorktreeId ?? undefined,
                linkedPRNumber: linkedPR,
                fallbackPRNumber: fallbackGitHubPRNumber,
                reason: 'manual',
                userRefresh: true
              }),
            () => {
              if (startedPRRefreshToken) {
                expireGitHubPRRefreshState(prCacheKey, startedPRRefreshToken)
              }
            }
          )
          // Read this click's settlement now; the key-wide slot can belong to another read after the card read.
          const prLookupFailed =
            !refreshedPR && useAppStore.getState().prRefreshStates[prCacheKey]?.status === 'error'
          if (!isCurrentRequest()) {
            return
          }
          // The PR read above owns GitHub's refresh status, checks and comments; the review card read only refreshes the card.
          await refreshHostedReviewForClick(
            groups,
            repo,
            branch,
            refreshedPR?.number ?? fallbackGitHubPRNumber
          ).catch(() => null)
          if (!isCurrentRequest()) {
            return
          }
          if (prLookupFailed) {
            refreshOutcome = 'error'
            return
          }
          if (refreshedPR) {
            refreshOutcome = 'pr'
            const prRequestKey = checksPanelAsyncResultKey(
              prCacheKey,
              branch,
              refreshedPR.number,
              refreshedPR.prRepo,
              refreshedPR.headSha
            )
            if (!isCurrentAsyncResult(initialRequestKey) && !isCurrentRequest()) {
              return
            }
            // Forced refresh may discover the number before React repaints; mark these checks current now.
            asyncResultKeyRef.current = prRequestKey
            // Comments survive head pushes, so a push mid-refresh must still clear commentsLoading.
            const isCurrentComments = (): boolean =>
              isCurrentRequest() &&
              checksPanelReviewStableKey(asyncResultKeyRef.current) ===
                checksPanelReviewStableKey(prRequestKey)
            // Warm the shared PR details cache only when a visible sidebar details consumer observes this PR.
            if (
              hasActivePullRequestSidebarDetailsSubscriber(
                getSidebarWorkItemDetailsCacheKey(repo, refreshedPR)
              )
            ) {
              void refreshGitHubSidebarCaches(repo, refreshedPR).catch(() => {})
            }
            await loadRefreshedPullRequestDetails(
              groups,
              repo,
              branch,
              refreshedPR,
              () => isCurrentRequest() && isCurrentAsyncResult(prRequestKey),
              isCurrentComments
            )
          } else if (isCurrentRequest()) {
            // A superseded or inconclusive lookup must not clear results no read will settle. A PR
            // that is really gone changes the read identity, and the section owners reset and re-read.
            refreshOutcome = 'no-pr'
          }
        } catch {
          refreshOutcome = 'error'
          // GitHub failures surface through the PR store's own classified state, which clears itself.
          if (isCurrentRequest() && refreshProvider !== 'github') {
            setManualFailure(getHostedReviewManualRefreshError(refreshProvider))
          }
        }
      },
      () => {
        recordManualRefreshBreadcrumb(groups, repo.id, refreshProvider, {
          event: 'done',
          outcome: refreshOutcome,
          durationMs: Date.now() - refreshStartedAt,
          currentRequest: isCurrentRequest()
        })
        if (isCurrentRequest()) {
          if (['review', 'no-review', 'pr', 'no-pr'].includes(refreshOutcome)) {
            setManualFailure(null)
          }
          refreshInFlightRef.current = false
          setIsRefreshing(false)
          // Rerun eligibility to clear resolved authentication errors even when Git state is unchanged.
          setEligibilityRefreshNonce((value) => value + 1)
        }
      }
    )
  }, [
    groups,
    repo,
    branch,
    activeConnectionId,
    activeWorktreeId,
    activeWorktreePath,
    activeWorktreePushTarget,
    prNumber,
    pr?.headSha,
    pr?.prRepo,
    prCacheKey,
    linkedPR,
    fallbackGitHubPRNumber,
    isFolder,
    gitStatusSnapshot,
    panelContextKey,
    fetchPRForBranch,
    expireGitHubPRRefreshState,
    isCurrentAsyncResult,
    ownerCopyHostId,
    ownerTarget,
    updateWorktreeGitIdentity,
    panelContextKeyRef,
    asyncResultKeyRef,
    setEligibilityRefreshNonce,
    setIsRefreshing,
    refreshRequestKeyRef,
    setGitStatusSnapshot,
    setManualFailure,
    refreshInFlightRef
  ])
  return { handleRefresh, manualRefreshError }
}

export type ChecksPanelRefreshState = ReturnType<typeof useChecksPanelManualRefresh>
