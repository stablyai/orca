import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { buildGitHubPRRefreshStateClearToken } from '@/store/github/refresh/pr-refresh-state'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitUpstreamStatus } from '@/runtime/source-control/git/runtime-git-sync-client'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import {
  hasChecksPanelGitStatusBranchChanged,
  readChecksPanelRefreshGitIdentitySnapshot,
  shouldCommitChecksPanelGitStatusSnapshot
} from './checks-panel-git-status-snapshot'

import { checksPanelAsyncResultKey } from './checks-panel-async-result-key'
import { checksPanelReviewStableKey } from '../comments/pr-comments-ai-launch-ack'
import { checksPanelLoadErrorMessage } from '../review-data/checks-panel-forge-owner'
import { recordChecksPanelPRRefreshBreadcrumb } from './checks-panel-pr-refresh-breadcrumb'
import { getHostedReviewManualRefreshError } from '../../hosted-review/provider-actions/github-refresh-error-copy'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import {
  checksPanelManualRefreshProvider,
  refreshChecksPanelHostedReview,
  refreshGitHubSidebarCaches,
  refreshHostedReviewForClick,
  useChecksPanelManualRefreshFailure
} from './hosted-review-manual-refresh'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'
import { runWithFinally } from '@/lib/run-with-finally'

// The manual Refresh is a user act: it may start a stopped WSL distro (E9).
const MANUAL_STATUS_READ = { admissionTier: 'interactive', wakeWslDistro: true } as const
export function useChecksPanelManualRefresh(model: ChecksPanelManualRefreshInput) {
  const {
    activeConnectionId,
    activeGitLabReview,
    activeWorktreeId,
    activeWorktreePath,
    activeWorktreePushTarget,
    asyncResultKeyRef,
    branch,
    expireGitHubPRRefreshState,
    fallbackGitHubPRNumber,
    fetchPRChecks,
    fetchPRComments,
    fetchPRForBranch,
    gitStatusSnapshot,
    hostedReviewCacheKey,
    isCurrentAsyncResult,
    isFolder,
    linkedPR,
    ownerCopyHostId,
    ownerTarget,
    panelContextKey,
    panelContextKeyRef,
    pollIntervalRef,
    pr,
    prCacheKey,
    prNumber,
    prevChecksRef,
    refreshInFlightRef,
    refreshRequestKeyRef,
    repo,
    setChecks,
    setChecksError,
    setChecksLoading,
    setComments,
    setCommentsLoading,
    setEligibilityRefreshNonce,
    setGitStatusSnapshot,
    setIsRefreshing,
    updateWorktreeGitIdentity
  } = model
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
    const refreshProvider = checksPanelManualRefreshProvider(model)
    let refreshOutcome = 'started'
    setIsRefreshing(true)
    recordChecksPanelPRRefreshBreadcrumb({
      event: 'start',
      provider: refreshProvider,
      repoId: repo.id,
      worktreeId: activeWorktreeId,
      branch,
      prCacheKey,
      prNumber: activeGitLabReview?.number ?? prNumber,
      prState: activeGitLabReview?.state ?? pr?.state,
      prChecksStatus: pr?.checksStatus,
      refreshState: prCacheKey ? useAppStore.getState().prRefreshStates[prCacheKey] : null
    })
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
              if (activeWorktreePushTarget) {
                freshRemoteStatus = await getRuntimeGitUpstreamStatus(
                  statusContext,
                  activeWorktreePushTarget
                )
              } else if (
                !freshRemoteStatus ||
                (freshRemoteStatus.ahead > 0 &&
                  freshRemoteStatus.behind > 0 &&
                  freshRemoteStatus.behindCommitsArePatchEquivalent === undefined)
              ) {
                freshRemoteStatus = await getRuntimeGitUpstreamStatus(statusContext)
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
              model,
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
            model,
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
            const isCurrentPR = () => isCurrentRequest() && isCurrentAsyncResult(prRequestKey)
            // Comments survive head pushes, so a push mid-refresh must still clear commentsLoading.
            const isCurrentCommentsPR = () =>
              isCurrentRequest() &&
              checksPanelReviewStableKey(asyncResultKeyRef.current) ===
                checksPanelReviewStableKey(prRequestKey)
            // Forced refresh may discover the number before React repaints; mark these checks current now.
            asyncResultKeyRef.current = prRequestKey
            // Pass fresh headSha directly; the closure predates force-pushes and PR-number changes.
            const refreshedChecks = fetchPRChecks(
              repo.path,
              refreshedPR.number,
              branch,
              refreshedPR.headSha,
              refreshedPR.prRepo,
              {
                force: true,
                ...repoOptions,
                throwOnError: true,
                wakeWslDistro: true,
                userRefresh: true
              }
            ).then(
              (result) => {
                if (!isCurrentPR()) {
                  return
                }
                setChecks(result)
                const signature = JSON.stringify(
                  result.map((c) => `${c.name}:${c.status}:${c.conclusion}`)
                )
                pollIntervalRef.current =
                  signature === prevChecksRef.current
                    ? Math.min(pollIntervalRef.current * 2, 120_000)
                    : 30_000
                prevChecksRef.current = signature
              },
              (err) => {
                if (!isCurrentPR()) {
                  return
                }
                console.warn('Failed to fetch PR checks:', err)
                setChecksError(
                  checksPanelLoadErrorMessage(err, repoOptions.repoOwnerExecutionHostId)
                )
              }
            )
            setChecksLoading(true)
            setCommentsLoading(true)
            const refreshedComments = fetchPRComments(repo.path, refreshedPR.number, {
              force: true,
              ...repoOptions,
              prRepo: refreshedPR.prRepo,
              userRefresh: true
            }).then(
              (result) => isCurrentPR() && setComments(result),
              (err) => {
                if (isCurrentPR()) {
                  console.warn('Failed to fetch PR comments:', err)
                  setComments(null)
                }
              }
            )
            await Promise.all([
              refreshedChecks.finally(() => isCurrentPR() && setChecksLoading(false)),
              refreshedComments.finally(() => isCurrentCommentsPR() && setCommentsLoading(false)),
              refreshGitHubSidebarCaches(repo, refreshedPR)
            ])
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
        recordChecksPanelPRRefreshBreadcrumb({
          event: 'done',
          provider: refreshProvider,
          repoId: repo.id,
          worktreeId: activeWorktreeId,
          branch,
          prCacheKey,
          prNumber: activeGitLabReview?.number ?? prNumber,
          prState: activeGitLabReview?.state ?? pr?.state,
          prChecksStatus: pr?.checksStatus,
          refreshState: prCacheKey ? useAppStore.getState().prRefreshStates[prCacheKey] : null,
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
    model,
    repo,
    branch,
    activeConnectionId,
    activeWorktreeId,
    activeWorktreePath,
    activeWorktreePushTarget,
    activeGitLabReview,
    prNumber,
    pr?.checksStatus,
    pr?.headSha,
    pr?.prRepo,
    pr?.state,
    prCacheKey,
    linkedPR,
    fallbackGitHubPRNumber,
    isFolder,
    gitStatusSnapshot,
    panelContextKey,
    fetchPRForBranch,
    fetchPRChecks,
    fetchPRComments,
    expireGitHubPRRefreshState,
    isCurrentAsyncResult,
    ownerCopyHostId,
    ownerTarget,
    updateWorktreeGitIdentity,
    panelContextKeyRef,
    asyncResultKeyRef,
    setCommentsLoading,
    setEligibilityRefreshNonce,
    prevChecksRef,
    setIsRefreshing,
    setChecksLoading,
    refreshRequestKeyRef,
    setChecks,
    setChecksError,
    setComments,
    setGitStatusSnapshot,
    setManualFailure,
    pollIntervalRef,
    refreshInFlightRef
  ])
  return { handleRefresh, manualRefreshError }
}

export type ChecksPanelRefreshState = ReturnType<typeof useChecksPanelManualRefresh>
