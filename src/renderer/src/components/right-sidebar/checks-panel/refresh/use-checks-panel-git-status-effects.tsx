import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAutomaticTrackerReads } from '@/store/github/refresh/use-automatic-tracker-reads'
import { useEffect, useRef } from 'react'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitUpstreamStatus } from '@/runtime/source-control/git/runtime-git-sync-client'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import { useAppStore } from '@/store/index'
import {
  buildChecksPanelEligibilityGitFingerprint,
  shouldClearChecksPanelGitStatusSnapshot,
  shouldCommitChecksPanelGitStatusSnapshot
} from './checks-panel-git-status-snapshot'
import {
  createCoalescedPollRunner,
  type CoalescedPollRunner
} from '../../../../lib/source-control/refresh/coalesced-poll-runner'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelReviewState } from '../review-state/use-checks-panel-review-state'
import type { ChecksPanelContextState } from '../review-state/use-checks-panel-context-state'

type ChecksPanelGitStatusEffectsInput = Pick<
  ChecksPanelControllerState,
  | 'activeConnectionId'
  | 'activeWorktreeId'
  | 'activeWorktreePath'
  | 'activeWorktreePushTarget'
  | 'branch'
  | 'eligibilityRefreshNonce'
  | 'getHostedReviewCreationEligibility'
  | 'gitStatusInvalidation'
  | 'gitStatusRefreshNonce'
  | 'gitStatusSnapshot'
  | 'gitStatusSnapshotRetryTimerRef'
  | 'isPanelVisible'
  | 'localExecutionScope'
  | 'ownerTarget'
  | 'panelContextKey'
  | 'panelContextKeyRef'
  | 'remoteStatusInvalidation'
  | 'repo'
  | 'repoConnectionId'
  | 'runtimeEnvironmentId'
  | 'setGitStatusProbeErrorContextKey'
  | 'setGitStatusRefreshNonce'
  | 'setGitStatusSnapshot'
  | 'setHostedReviewCreationSnapshot'
  | 'sshConnectionStatus'
  | 'updateWorktreeGitIdentity'
> &
  Pick<
    ChecksPanelReviewState,
    | 'eligibilityHeadOidRef'
    | 'gitStatusReadyForPanelContext'
    | 'hasUncommittedChanges'
    | 'hostedReviewCreationRequestKey'
    | 'remoteStatus'
  > &
  Pick<
    ChecksPanelContextState,
    | 'isFolder'
    | 'linkedAzureDevOpsPR'
    | 'linkedBitbucketPR'
    | 'linkedGiteaPR'
    | 'linkedGitLabMR'
    | 'linkedPR'
    | 'fallbackGitHubPRNumber'
  >

const GIT_STATUS_FAILURE_RETRY_MS = 3000
// Why no line stats: the panel reads only dirty/head/branch/upstream, never per-file counts.
const GIT_STATUS_READ_OPTIONS = { admissionTier: 'status', includeLineStats: false } as const
const CHECKS_PANEL_GIT_STATUS_MIN_INTERVAL_MS = 3000
const CHECKS_PANEL_GIT_STATUS_SLOW_BACKOFF = {
  idleMultiplier: 1,
  changeSignalMultiplier: 1,
  maxIntervalMs: 5 * 60_000
}

export function useChecksPanelGitStatusEffects(model: ChecksPanelGitStatusEffectsInput) {
  const {
    activeConnectionId,
    activeWorktreeId,
    activeWorktreePath,
    activeWorktreePushTarget,
    branch,
    eligibilityHeadOidRef,
    eligibilityRefreshNonce,
    getHostedReviewCreationEligibility,
    gitStatusInvalidation,
    gitStatusReadyForPanelContext,
    gitStatusRefreshNonce,
    gitStatusSnapshot,
    gitStatusSnapshotRetryTimerRef,
    hasUncommittedChanges,
    hostedReviewCreationRequestKey,
    isFolder,
    isPanelVisible,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    linkedPR,
    fallbackGitHubPRNumber,
    localExecutionScope,
    ownerTarget,
    panelContextKey,
    panelContextKeyRef,
    remoteStatus,
    remoteStatusInvalidation,
    repo,
    repoConnectionId,
    runtimeEnvironmentId,
    setGitStatusProbeErrorContextKey,
    setGitStatusRefreshNonce,
    setGitStatusSnapshot,
    setHostedReviewCreationSnapshot,
    sshConnectionStatus,
    updateWorktreeGitIdentity
  } = model
  const gitStatusRequestRef = useRef<(() => Promise<void>) | null>(null)
  const gitStatusPollRunnerRef = useRef<CoalescedPollRunner | null>(null)
  const gitStatusPollingReady = Boolean(
    repo &&
    !isFolder &&
    branch &&
    isPanelVisible &&
    activeWorktreeId &&
    activeWorktreePath &&
    (runtimeEnvironmentId || !repoConnectionId || sshConnectionStatus === 'connected')
  )

  // Why primitives: the poller replaces the entries array on every line-count change, which the panel never reads.
  const storeDirty = (gitStatusInvalidation?.length ?? 0) > 0
  const storeHead = useAppStore((s) =>
    activeWorktreeId ? s.gitStatusHeadByWorktree[activeWorktreeId] : undefined
  )
  const committedSnapshotStoreRef = useRef(gitStatusInvalidation)
  const storeSeenRef = useRef({ storeDirty, storeHead })
  const snapshotHead = gitStatusSnapshot?.gitIdentity?.head?.trim() || storeHead
  const snapshotMissedStore =
    gitStatusPollingReady &&
    gitStatusSnapshot?.contextKey === panelContextKey &&
    (gitStatusSnapshot.hasUncommittedChanges !== storeDirty ||
      (Boolean(storeHead) && snapshotHead !== storeHead))

  // Why: a read that caught a state the store never saw (or committed after a newer entries array landed)
  // must heal once per newer entries publication without staling an in-flight read.
  useEffect(() => {
    const previous = storeSeenRef.current
    storeSeenRef.current = { storeDirty, storeHead }
    if (
      snapshotMissedStore &&
      committedSnapshotStoreRef.current !== gitStatusInvalidation &&
      // A dirty or head change already re-runs the read below; triggering here would duplicate it.
      previous.storeDirty === storeDirty &&
      previous.storeHead === storeHead
    ) {
      committedSnapshotStoreRef.current = gitStatusInvalidation
      gitStatusPollRunnerRef.current?.run()
    }
  }, [gitStatusInvalidation, gitStatusSnapshot, snapshotMissedStore, storeDirty, storeHead])

  useEffect(() => {
    const runner = createCoalescedPollRunner(
      () => gitStatusRequestRef.current?.() ?? Promise.resolve(),
      {
        minIntervalMs: CHECKS_PANEL_GIT_STATUS_MIN_INTERVAL_MS,
        slowTaskBackoff: CHECKS_PANEL_GIT_STATUS_SLOW_BACKOFF
      }
    )
    gitStatusPollRunnerRef.current = runner
    return () => {
      gitStatusRequestRef.current = null
      runner.dispose()
      if (gitStatusPollRunnerRef.current === runner) {
        gitStatusPollRunnerRef.current = null
      }
    }
  }, [gitStatusPollingReady, panelContextKey])

  useEffect(() => {
    if (!gitStatusPollingReady || !ownerTarget || !activeWorktreeId || !activeWorktreePath) {
      if (gitStatusSnapshotRetryTimerRef.current) {
        clearTimeout(gitStatusSnapshotRetryTimerRef.current)
        gitStatusSnapshotRetryTimerRef.current = null
      }
      gitStatusRequestRef.current = null
      // Hiding or losing SSH stops new work; retain retryable same-context create eligibility.
      return
    }
    let stale = false
    const requestContextKey = panelContextKey
    // Worktree-keyed global maps only invalidate; fetch an owner-scoped local snapshot.
    if (gitStatusSnapshotRetryTimerRef.current) {
      clearTimeout(gitStatusSnapshotRetryTimerRef.current)
      gitStatusSnapshotRetryTimerRef.current = null
    }
    setGitStatusSnapshot((snapshot) =>
      shouldClearChecksPanelGitStatusSnapshot(snapshot, requestContextKey) ? null : snapshot
    )
    // Why one resolution: a same-path twin must not get this copy's transport, SSH target or answer.
    const copy = resolveWorktreeGitCopyNow(activeWorktreeId)
    if (!copy) {
      return
    }
    const context = {
      target: copy.transport,
      worktreeId: activeWorktreeId,
      worktreePath: activeWorktreePath,
      connectionId: copy.connectionId
    }
    const ownerHostId = copy.hostId
    const runRequest = async (): Promise<void> => {
      const storeInvalidationAtStart = useAppStore.getState().gitStatusByWorktree[activeWorktreeId]
      try {
        const status = await getRuntimeGitStatus(context, GIT_STATUS_READ_OPTIONS)
        if (
          !stale &&
          shouldCommitChecksPanelGitStatusSnapshot(panelContextKeyRef.current, requestContextKey)
        ) {
          // Checks may be the sole Git surface; commit branch identity before upstream refresh can fail.
          updateWorktreeGitIdentity(
            activeWorktreeId,
            {
              head: status.head,
              branch: status.branch ?? (status.head ? null : undefined)
            },
            ownerHostId
          )
        }
        let freshRemoteStatus = status.upstreamStatus
        if (activeWorktreePushTarget) {
          freshRemoteStatus = await getRuntimeGitUpstreamStatus(context, activeWorktreePushTarget)
        } else if (
          !freshRemoteStatus ||
          (freshRemoteStatus.ahead > 0 &&
            freshRemoteStatus.behind > 0 &&
            freshRemoteStatus.behindCommitsArePatchEquivalent === undefined)
        ) {
          freshRemoteStatus = await getRuntimeGitUpstreamStatus(context)
        }
        if (
          !stale &&
          shouldCommitChecksPanelGitStatusSnapshot(panelContextKeyRef.current, requestContextKey)
        ) {
          committedSnapshotStoreRef.current = storeInvalidationAtStart
          setGitStatusSnapshot({
            contextKey: requestContextKey,
            hasUncommittedChanges: status.entries.length > 0,
            remoteStatus: freshRemoteStatus,
            gitIdentity: {
              head: status.head,
              branch: status.branch ?? (status.head ? null : undefined)
            }
          })
          setGitStatusProbeErrorContextKey((key) => (key === requestContextKey ? null : key))
        }
      } catch (error) {
        console.warn('[ChecksPanel] git status refresh before eligibility failed', error)
        if (!stale) {
          // Retain valid same-branch creation state through transient host errors; retry while visible.
          setGitStatusSnapshot((snapshot) =>
            shouldClearChecksPanelGitStatusSnapshot(snapshot, requestContextKey) ? null : snapshot
          )
          // Record probe failures instead of leaving Checking branch status indefinitely.
          if (
            shouldCommitChecksPanelGitStatusSnapshot(panelContextKeyRef.current, requestContextKey)
          ) {
            setGitStatusProbeErrorContextKey(requestContextKey)
          }
          gitStatusSnapshotRetryTimerRef.current = setTimeout(() => {
            gitStatusSnapshotRetryTimerRef.current = null
            if (
              shouldCommitChecksPanelGitStatusSnapshot(
                panelContextKeyRef.current,
                requestContextKey
              )
            ) {
              setGitStatusRefreshNonce((value) => value + 1)
            }
          }, GIT_STATUS_FAILURE_RETRY_MS)
        }
      }
    }
    gitStatusRequestRef.current = runRequest
    gitStatusPollRunnerRef.current?.run()
    return () => {
      stale = true
      if (gitStatusRequestRef.current === runRequest) {
        gitStatusRequestRef.current = null
      }
      if (gitStatusSnapshotRetryTimerRef.current) {
        clearTimeout(gitStatusSnapshotRetryTimerRef.current)
        gitStatusSnapshotRetryTimerRef.current = null
      }
    }
  }, [
    activeWorktreePushTarget,
    activeWorktreeId,
    activeWorktreePath,
    activeConnectionId,
    branch,
    gitStatusPollingReady,
    gitStatusRefreshNonce,
    isFolder,
    isPanelVisible,
    ownerTarget,
    panelContextKey,
    repo,
    repoConnectionId,
    remoteStatusInvalidation,
    runtimeEnvironmentId,
    sshConnectionStatus,
    updateWorktreeGitIdentity,
    setGitStatusProbeErrorContextKey,
    setGitStatusSnapshot,
    gitStatusSnapshotRetryTimerRef,
    setGitStatusRefreshNonce,
    panelContextKeyRef,
    storeDirty,
    storeHead
  ])

  const trackerReadsAllowed = useAutomaticTrackerReads(repo ? getRepoExecutionHostId(repo) : null)
  const consumedEligibilityRefresh = useRef(0)
  useEffect(() => {
    if (!repo || isFolder || !branch) {
      return setHostedReviewCreationSnapshot(null)
    }
    const userInitiated = eligibilityRefreshNonce !== consumedEligibilityRefresh.current
    const contextReady = isPanelVisible && gitStatusReadyForPanelContext
    if (!contextReady || (!trackerReadsAllowed && !userInitiated)) {
      return
    }
    consumedEligibilityRefresh.current = eligibilityRefreshNonce
    let stale = false
    const requestStartedAt = Date.now()
    const requestGitFingerprint = buildChecksPanelEligibilityGitFingerprint({
      headOid: eligibilityHeadOidRef.current,
      hasUncommittedChanges,
      hasUpstream: remoteStatus?.hasUpstream,
      ahead: remoteStatus?.ahead,
      behind: remoteStatus?.behind,
      base: repo.worktreeBaseRef ?? null,
      runtimeEnvironmentId,
      repoConnectionId,
      localExecutionScope
    })
    void getHostedReviewCreationEligibility({
      ...(userInitiated ? { userInitiated: true, wakeWslDistro: true } : {}),
      repoPath: repo.path,
      repoId: repo.id,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
      ...(activeWorktreePath ? { worktreePath: activeWorktreePath } : {}),
      branch,
      base: repo.worktreeBaseRef ?? null,
      hasUncommittedChanges,
      hasUpstream: remoteStatus?.hasUpstream,
      ahead: remoteStatus?.ahead,
      behind: remoteStatus?.behind,
      linkedGitHubPR: linkedPR,
      fallbackGitHubPR: fallbackGitHubPRNumber,
      linkedGitLabMR,
      linkedBitbucketPR,
      linkedAzureDevOpsPR,
      linkedGiteaPR,
      currentHeadOid: eligibilityHeadOidRef.current
    })
      .then((result) => {
        if (!stale && !result.requiresExplicitCheck) {
          setHostedReviewCreationSnapshot({
            requestKey: hostedReviewCreationRequestKey,
            contextKey: panelContextKey,
            repoId: repo.id,
            worktreeId: activeWorktreeId,
            branch,
            requestStartedAt,
            completedAt: Date.now(),
            gitFingerprint: requestGitFingerprint,
            data: result
          })
        }
      })
      .catch(() => {
        // Keep the last confirmed snapshot so transient GitHub outages do not tear down a clean composer.
      })
    return () => {
      stale = true
    }
  }, [
    panelContextKey,
    runtimeEnvironmentId,
    repoConnectionId,
    activeWorktreeId,
    activeWorktreePath,
    branch,
    getHostedReviewCreationEligibility,
    trackerReadsAllowed,
    gitStatusReadyForPanelContext,
    hasUncommittedChanges,
    hostedReviewCreationRequestKey,
    eligibilityRefreshNonce,
    localExecutionScope,
    isFolder,
    isPanelVisible,
    linkedPR,
    fallbackGitHubPRNumber,
    linkedGitLabMR,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR,
    remoteStatus?.ahead,
    remoteStatus?.behind,
    remoteStatus?.hasUpstream,
    repo,
    eligibilityHeadOidRef,
    setHostedReviewCreationSnapshot
  ])
}
