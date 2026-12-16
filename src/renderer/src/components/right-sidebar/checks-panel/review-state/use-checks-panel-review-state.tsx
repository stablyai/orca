import { useCallback, useMemo, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { prChecksCacheSuffix, prCommentsCacheSuffix } from '@/store/github/cache/cache-identity'
import { getGitHubRepoCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import {
  buildChecksPanelEligibilityGitFingerprint,
  readChecksPanelGitStatusSnapshot,
  readChecksPanelPublishActionGitStatus
} from '../refresh/checks-panel-git-status-snapshot'
import { resolveHostedReviewCreationProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-creation-providers'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { resolveChecksPanelReviewLookup } from './checks-panel-review-lookup-authority'
import {
  computeChecksPanelConfirmedReadiness,
  isChecksPanelHardErrorCleared,
  type ChecksPanelConfirmedReadinessInput
} from '../review-actions/checks-panel-review-creation'
import {
  getPullRequestGenerationRecordKey,
  getPullRequestGenerationSeedRestoreKey,
  markPullRequestGenerationRequiresPushBeforeCreate
} from '@/store/slices/hosted-review/generation/pull-request-generation'
import type { PullRequestGenerationContext } from '@/store/slices/hosted-review/generation/pull-request-generation-state'
import { DEFAULT_SOURCE_CONTROL_AI_PR_CREATION_DEFAULTS } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  resolveSourceControlAiEnabled,
  resolveSourceControlAiPrCreationDefaults
} from '../../../../../../shared/source-control/ai/source-control-ai-operation-policy'
import { resolveSourceControlAiForOperation } from '../../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { getRuntimeGitRepoDiscoveryHostKey } from '@/runtime/source-control/git/runtime-git-client-context'
import type { ChecksPanelReviewStateInput } from './review-state-dependencies'
import { useTranslate } from '@/i18n/use-translate'

export function useChecksPanelReviewState(model: ChecksPanelReviewStateInput) {
  const t = useTranslate()
  const {
    activeReview,
    activeWorktree,
    activeWorktreeId,
    activeWorktreePath,
    branch,
    fallbackGitHubPRNumber,
    fetchUpstreamStatus,
    gitStatusInvalidation,
    gitStatusSnapshot,
    hardRefreshError,
    hostedReview,
    hostedReviewCreationSnapshot,
    isFolder,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    linkedPR,
    linkedReviewNumber,
    localExecutionScope,
    ownerTarget,
    panelContextKey,
    pr,
    prCacheKey,
    prRefreshStateNow,
    prCachedHasPR,
    prGenerationRecords,
    prNumber,
    remoteStatusInvalidation,
    repo,
    repoConnectionId,
    runtimeEnvironmentId,
    settings,
    updatePullRequestGenerationRecord
  } = model
  // Select timestamps only to avoid rerunning entry-refresh on unrelated cache mutations; see docs/refresh-on-checks-tab.md.
  const prFetchedAt = useAppStoreKey('prCache', (prCache) =>
    prCacheKey ? prCache[prCacheKey]?.fetchedAt : undefined
  )
  const isGitHubPRCacheTarget = Boolean(
    repo &&
    prNumber &&
    activeReview?.provider !== 'gitlab' &&
    (activeReview || linkedGitLabMR === null)
  )
  const checksHeadCacheKey = isGitHubPRCacheTarget
    ? getGitHubRepoCacheKey(
        repo!.path,
        repo!.id,
        prChecksCacheSuffix(prNumber!, pr?.prRepo, pr?.headSha),
        settings,
        repo!.connectionId,
        repo!.executionHostId,
        true
      )
    : ''
  const checksLegacyCacheKey =
    isGitHubPRCacheTarget && pr?.headSha
      ? getGitHubRepoCacheKey(
          repo!.path,
          repo!.id,
          prChecksCacheSuffix(prNumber!, pr?.prRepo),
          settings,
          repo!.connectionId,
          repo!.executionHostId,
          true
        )
      : checksHeadCacheKey
  const prHeadSha = pr?.headSha
  const checksCacheKey = useAppStoreKey('checksCache', (checksCache) => {
    if (!checksHeadCacheKey) {
      return ''
    }
    if (checksCache[checksHeadCacheKey]) {
      return checksHeadCacheKey
    }
    const legacyEntry = checksCache[checksLegacyCacheKey]
    if (legacyEntry && (!prHeadSha || legacyEntry.headSha === prHeadSha)) {
      return checksLegacyCacheKey
    }
    return checksHeadCacheKey
  })
  const commentsCacheKey = isGitHubPRCacheTarget
    ? getGitHubRepoCacheKey(
        repo!.path,
        repo!.id,
        prCommentsCacheSuffix(prNumber!, pr?.prRepo),
        settings,
        repo!.connectionId,
        repo!.executionHostId,
        true
      )
    : ''
  const checksFetchedAt = useAppStoreKey('checksCache', (checksCache) =>
    checksCacheKey ? checksCache[checksCacheKey]?.fetchedAt : undefined
  )
  const commentsFetchedAt = useAppStoreKey('commentsCache', (commentsCache) =>
    commentsCacheKey ? commentsCache[commentsCacheKey]?.fetchedAt : undefined
  )

  const hostedReviewCreationRequestKey =
    repo && branch
      ? JSON.stringify({
          repoId: repo.id,
          repoPath: repo.path,
          worktreeId: activeWorktreeId ?? null,
          worktreePath: activeWorktreePath,
          runtimeEnvironmentId,
          connectionId: repoConnectionId,
          branch,
          base: repo.worktreeBaseRef ?? null,
          hasUncommittedChanges:
            gitStatusSnapshot?.contextKey === panelContextKey
              ? gitStatusSnapshot.hasUncommittedChanges
              : null,
          hasUpstream:
            gitStatusSnapshot?.contextKey === panelContextKey
              ? (gitStatusSnapshot.remoteStatus?.hasUpstream ?? null)
              : null,
          ahead:
            gitStatusSnapshot?.contextKey === panelContextKey
              ? (gitStatusSnapshot.remoteStatus?.ahead ?? null)
              : null,
          behind:
            gitStatusSnapshot?.contextKey === panelContextKey
              ? (gitStatusSnapshot.remoteStatus?.behind ?? null)
              : null,
          linkedGitHubPR: linkedPR,
          fallbackGitHubPR: fallbackGitHubPRNumber,
          linkedGitLabMR,
          linkedBitbucketPR,
          linkedAzureDevOpsPR,
          linkedGiteaPR
        })
      : ''
  const gitStatusInputs = readChecksPanelGitStatusSnapshot(gitStatusSnapshot, panelContextKey)
  const gitStatusReadyForPanelContext = gitStatusInputs.hasUncommittedChanges !== undefined
  const hasUncommittedChanges = gitStatusInputs.hasUncommittedChanges
  const remoteStatus = gitStatusInputs.remoteStatus
  const eligibilityHeadOid =
    gitStatusSnapshot?.contextKey === panelContextKey
      ? (gitStatusSnapshot.gitIdentity?.head ?? null)
      : null
  // Read HEAD through a ref to drop stale confirmation without retriggering the eligibility request.
  const eligibilityHeadOidRef = useRef(eligibilityHeadOid)
  eligibilityHeadOidRef.current = eligibilityHeadOid
  const eligibilityGitFingerprint = gitStatusReadyForPanelContext
    ? buildChecksPanelEligibilityGitFingerprint({
        headOid: eligibilityHeadOid,
        hasUncommittedChanges,
        hasUpstream: remoteStatus?.hasUpstream,
        ahead: remoteStatus?.ahead,
        behind: remoteStatus?.behind,
        base: repo?.worktreeBaseRef ?? null,
        runtimeEnvironmentId,
        repoConnectionId,
        localExecutionScope
      })
    : null
  // Publish may use poller fallback while the stricter snapshot is delayed, but still rejects dirty status.
  const publishActionGitStatusInputs = readChecksPanelPublishActionGitStatus({
    snapshot: gitStatusSnapshot,
    contextKey: panelContextKey,
    fallbackEntries: gitStatusInvalidation,
    fallbackRemoteStatus: remoteStatusInvalidation
  })
  const publishActionHasUncommittedChanges =
    publishActionGitStatusInputs.hasUncommittedChanges ?? true
  const publishActionRemoteStatus = publishActionGitStatusInputs.remoteStatus
  const hostedReviewCreation =
    hostedReviewCreationSnapshot?.requestKey === hostedReviewCreationRequestKey
      ? hostedReviewCreationSnapshot.data
      : null
  const hostedReviewCreateProvider = resolveHostedReviewCreationProvider(
    hostedReviewCreation?.provider
  )
  // Only GitHub uses its refresh coordinator; linked reviews disambiguate the provider resolver's null-to-GitHub default.
  const hasNonGitHubLinkedReview =
    activeWorktree?.linkedGitLabMR != null ||
    activeWorktree?.linkedBitbucketPR != null ||
    activeWorktree?.linkedAzureDevOpsPR != null ||
    activeWorktree?.linkedGiteaPR != null
  const isGitHubReviewContext = hostedReviewCreation
    ? hostedReviewCreation.provider === 'github'
    : !hasNonGitHubLinkedReview
  const hostedReviewCreateCopy = localizedHostedReviewCopy(hostedReviewCreateProvider, t)
  // Demote cached absence to unknown across eligibility contexts; PR cache keys omit push targets.
  const prCachedHasPRForContext =
    hostedReviewCreationSnapshot && hostedReviewCreationSnapshot.contextKey !== panelContextKey
      ? null
      : prCachedHasPR
  const checksPanelReviewLookupResult = resolveChecksPanelReviewLookup({
    pr,
    prCachedHasPR: prCachedHasPRForContext,
    hostedReview,
    linkedReviewNumber,
    eligibilityReviewLookupOutcome: hostedReviewCreation?.reviewLookupOutcome ?? null,
    eligibilityReview: hostedReviewCreation?.review ?? null
  })
  const checksPanelReviewLookup = checksPanelReviewLookupResult.state
  // Use the last eligibility snapshot; live canCreate would be circular and flap during transient failures.
  const hardErrorObservedAt =
    isGitHubReviewContext && hardRefreshError && hardRefreshError.contextKey === panelContextKey
      ? hardRefreshError.observedAt
      : undefined
  const confirmedReadinessInput: ChecksPanelConfirmedReadinessInput = {
    contextKeyMatches: hostedReviewCreationSnapshot?.contextKey === panelContextKey,
    eligibility: hostedReviewCreationSnapshot?.data ?? null,
    eligibilityCompletedAt: hostedReviewCreationSnapshot?.completedAt,
    eligibilityRequestStartedAt: hostedReviewCreationSnapshot?.requestStartedAt,
    reviewLookup: checksPanelReviewLookup,
    hardErrorObservedAt,
    gitSnapshotMatches:
      eligibilityGitFingerprint !== null &&
      hostedReviewCreationSnapshot?.gitFingerprint === eligibilityGitFingerprint,
    now: prRefreshStateNow
  }
  const confirmedReadiness = computeChecksPanelConfirmedReadiness(confirmedReadinessInput)
  // Retries cannot clear sticky hard errors without a qualifying eligibility result.
  const checksPanelHasHardRefreshError =
    hardErrorObservedAt !== undefined && !isChecksPanelHardErrorCleared(confirmedReadinessInput)
  const activePullRequestGenerationKey = getPullRequestGenerationRecordKey({
    worktreeId: activeWorktreeId,
    worktreePath: activeWorktreePath,
    repoId: repo?.id,
    branch
  })
  const activePullRequestGenerationRecordCandidate = activePullRequestGenerationKey
    ? (prGenerationRecords[activePullRequestGenerationKey] ?? null)
    : null
  const activePullRequestGenerationRecord =
    activePullRequestGenerationRecordCandidate &&
    activePullRequestGenerationRecordCandidate.context.repoId === repo?.id &&
    activePullRequestGenerationRecordCandidate.context.branch === branch
      ? activePullRequestGenerationRecordCandidate
      : null
  const activePullRequestGenerationSeedRestoreKey = getPullRequestGenerationSeedRestoreKey({
    recordKey: activePullRequestGenerationKey,
    record: activePullRequestGenerationRecord
  })
  const createPrPushFirst = activePullRequestGenerationRecord?.requiresPushBeforeCreate === true
  const handleBranchChangedByPullRequestGeneration = useCallback(
    async (generationKey: string, context: PullRequestGenerationContext): Promise<void> => {
      if (!context.worktreeId || !context.worktreePath) {
        return
      }
      // Generation may rebase; persist its push requirement because leaving Checks unmounts the panel.
      updatePullRequestGenerationRecord(generationKey, (record) =>
        markPullRequestGenerationRequiresPushBeforeCreate({
          record,
          requestId: context.requestId
        })
      )
      try {
        await fetchUpstreamStatus(
          context.worktreeId,
          context.worktreePath,
          context.connectionId,
          undefined,
          {
            runtimeTarget: context.runtimeTarget
          }
        )
      } catch (error) {
        console.warn('[ChecksPanel] post-generation upstream refresh failed', error)
      }
    },
    [fetchUpstreamStatus, updatePullRequestGenerationRecord]
  )
  const prCreationDefaults = useMemo(() => {
    if (!settings) {
      return DEFAULT_SOURCE_CONTROL_AI_PR_CREATION_DEFAULTS
    }
    const hostKey = getRuntimeGitRepoDiscoveryHostKey(
      ownerTarget ?? { kind: 'local' },
      repo,
      repo?.connectionId
    )
    const resolved = resolveSourceControlAiForOperation({
      settings,
      repo,
      operation: 'pullRequest',
      discoveryHostKey: hostKey,
      prCreationProductDefaults: DEFAULT_SOURCE_CONTROL_AI_PR_CREATION_DEFAULTS
    })
    return resolved.ok
      ? resolved.value.prCreationDefaults
      : resolveSourceControlAiPrCreationDefaults({
          settings,
          repo,
          prCreationProductDefaults: DEFAULT_SOURCE_CONTROL_AI_PR_CREATION_DEFAULTS
        })
  }, [ownerTarget, repo, settings])
  const sourceControlAiActionsVisible = useMemo(
    () => (settings ? resolveSourceControlAiEnabled({ settings, repo }) : false),
    [repo, settings]
  )
  // Transient failures preserve confirmed composers but cannot open unconfirmed ones.
  const createComposerOpen =
    !isFolder && !activeReview && Boolean(branch) && confirmedReadiness.confirmed
  return {
    prFetchedAt,
    checksCacheKey,
    commentsCacheKey,
    checksFetchedAt,
    commentsFetchedAt,
    hostedReviewCreationRequestKey,
    gitStatusInputs,
    gitStatusReadyForPanelContext,
    hasUncommittedChanges,
    remoteStatus,
    eligibilityHeadOid,
    eligibilityHeadOidRef,
    eligibilityGitFingerprint,
    publishActionGitStatusInputs,
    publishActionHasUncommittedChanges,
    publishActionRemoteStatus,
    hostedReviewCreation,
    hostedReviewCreateProvider,
    hasNonGitHubLinkedReview,
    isGitHubReviewContext,
    hostedReviewCreateCopy,
    prCachedHasPRForContext,
    checksPanelReviewLookupResult,
    checksPanelReviewLookup,
    hardErrorObservedAt,
    confirmedReadinessInput,
    confirmedReadiness,
    checksPanelHasHardRefreshError,
    activePullRequestGenerationKey,
    activePullRequestGenerationRecordCandidate,
    activePullRequestGenerationRecord,
    activePullRequestGenerationSeedRestoreKey,
    createPrPushFirst,
    handleBranchChangedByPullRequestGeneration,
    prCreationDefaults,
    sourceControlAiActionsVisible,
    createComposerOpen
  }
}

export type ChecksPanelReviewState = ReturnType<typeof useChecksPanelReviewState>
