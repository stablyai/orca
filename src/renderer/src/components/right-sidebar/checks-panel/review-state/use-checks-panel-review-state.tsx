import { useCallback, useMemo, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { prChecksCacheSuffix, prCommentsCacheSuffix } from '@/store/github/cache/cache-identity'
import { getGitHubRepoCacheKey } from '#shared/github/cache/github-cache-key'
import {
  buildChecksPanelEligibilityGitFingerprint,
  readChecksPanelGitStatusSnapshot,
  readChecksPanelPublishActionGitStatus
} from '../refresh/checks-panel-git-status-snapshot'
import { resolveHostedReviewCreationProvider } from '#shared/source-control/hosted-review/hosted-review-creation-providers'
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
import { DEFAULT_SOURCE_CONTROL_AI_PR_CREATION_DEFAULTS } from '#shared/source-control/ai/settings/source-control-ai-settings'
import {
  resolveSourceControlAiEnabled,
  resolveSourceControlAiPrCreationDefaults
} from '#shared/source-control/ai/source-control-ai-operation-policy'
import { resolveSourceControlAiForOperation } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import { getRuntimeGitRepoDiscoveryHostKey } from '@/runtime/source-control/git/runtime-git-client-context'
import { useTranslate } from '@/i18n/use-translate'
import { countCommitsMissingFromReview } from '../../hosted-review/provider-actions/unpushed-commits-merge-confirmation'
import type { ChecksPanelGroups } from '../panel/panel-groups'

function resolveGitHubReviewDetailKeys(
  workspace: ChecksPanelGroups['workspace'],
  review: ChecksPanelGroups['review'],
  isGitHubReviewContext: boolean
) {
  const { activeWorktree, repo, settings } = workspace
  const { activeReview, hostedReview, pr, prNumber } = review
  const hasNonGitHubLinkedReview =
    activeWorktree?.linkedGitLabMR != null ||
    activeWorktree?.linkedBitbucketPR != null ||
    activeWorktree?.linkedAzureDevOpsPR != null ||
    activeWorktree?.linkedGiteaPR != null
  const isGitHubProviderEligible = hasNonGitHubLinkedReview
    ? false
    : activeReview
      ? activeReview.provider === 'github'
      : hostedReview && hostedReview.provider !== 'unsupported'
        ? hostedReview.provider === 'github'
        : isGitHubReviewContext
  const isGitHubPRCacheTarget = Boolean(
    repo && prNumber && !hasNonGitHubLinkedReview && activeReview?.provider === 'github'
  )
  if (!isGitHubPRCacheTarget || !repo || !prNumber) {
    return {
      hasNonGitHubLinkedReview,
      isGitHubProviderEligible,
      isGitHubPRCacheTarget,
      checksHeadCacheKey: '',
      checksLegacyCacheKey: '',
      commentsCacheKey: ''
    }
  }
  const keyFor = (suffix: string) =>
    getGitHubRepoCacheKey(
      repo.path,
      repo.id,
      suffix,
      settings,
      repo.connectionId,
      repo.executionHostId,
      true
    )
  const checksHeadCacheKey = keyFor(prChecksCacheSuffix(prNumber, pr?.prRepo, pr?.headSha))
  return {
    hasNonGitHubLinkedReview,
    isGitHubProviderEligible,
    isGitHubPRCacheTarget,
    checksHeadCacheKey,
    checksLegacyCacheKey: pr?.headSha
      ? keyFor(prChecksCacheSuffix(prNumber, pr?.prRepo))
      : checksHeadCacheKey,
    commentsCacheKey: keyFor(prCommentsCacheSuffix(prNumber, pr?.prRepo))
  }
}

function resolveChecksCacheKey(
  checksCache: Record<string, { headSha?: string } | undefined>,
  headKey: string,
  legacyKey: string,
  prHeadSha: string | undefined
): string {
  if (!headKey || checksCache[headKey]) {
    return headKey
  }
  const legacy = checksCache[legacyKey]
  return legacy && (!prHeadSha || legacy.headSha === prHeadSha) ? legacyKey : headKey
}

export function useChecksPanelReviewState({
  workspace,
  panel,
  creation,
  gitStatus,
  review
}: Pick<ChecksPanelGroups, 'workspace' | 'panel' | 'creation' | 'gitStatus' | 'review'>) {
  const t = useTranslate()
  const {
    activeWorktreeId,
    activeWorktreePath,
    branch,
    localExecutionScope,
    ownerCopyHostId,
    ownerTarget,
    repo,
    repoConnectionId,
    runtimeEnvironmentId,
    settings
  } = workspace
  const { isPanelVisible, panelContextKey } = panel
  const { hardRefreshError, hostedReviewCreationSnapshot, prGenerationRecords } = creation
  const { gitStatusInvalidation, gitStatusSnapshot, remoteStatusInvalidation } = gitStatus
  const { fetchUpstreamStatus, updatePullRequestGenerationRecord } = appStoreActions
  const {
    activeReview,
    fallbackGitHubPRNumber,
    hostedReview,
    isFolder,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    linkedPR,
    linkedReviewNumber,
    pr,
    prCacheKey,
    prRefreshStateNow,
    prCachedHasPR
  } = review
  // Select timestamps only while visible to avoid entry-refresh or hidden commits on cache churn.
  const prFetchedAt = useAppStoreKey('prCache', (prCache) =>
    isPanelVisible && prCacheKey ? prCache[prCacheKey]?.fetchedAt : undefined
  )
  // Only GitHub uses its refresh coordinator; linked reviews disambiguate the provider resolver's null-to-GitHub default.
  const {
    hasNonGitHubLinkedReview,
    isGitHubPRCacheTarget,
    checksHeadCacheKey,
    checksLegacyCacheKey,
    commentsCacheKey
  } = resolveGitHubReviewDetailKeys(workspace, review, true)
  const prHeadSha = pr?.headSha
  const checksCacheKey = useAppStoreKey('checksCache', (checksCache) =>
    isPanelVisible
      ? resolveChecksCacheKey(checksCache, checksHeadCacheKey, checksLegacyCacheKey, prHeadSha)
      : checksHeadCacheKey
  )
  const checksFetchedAt = useAppStoreKey('checksCache', (checksCache) =>
    isPanelVisible && checksCacheKey ? checksCache[checksCacheKey]?.fetchedAt : undefined
  )
  const commentsCacheEntry = useAppStoreKey('commentsCache', (commentsCache) =>
    isPanelVisible && commentsCacheKey ? commentsCache[commentsCacheKey] : undefined
  )
  const commentsFetchedAt = commentsCacheEntry?.fetchedAt
  const cachedComments = commentsCacheEntry?.data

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
  const unpushedCount = activeReview
    ? countCommitsMissingFromReview(activeReview, remoteStatus, eligibilityHeadOid)
    : 0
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
  const isGitHubReviewContext = hostedReviewCreation
    ? hostedReviewCreation.provider === 'github'
    : !hasNonGitHubLinkedReview
  const isGitHubProviderEligible = resolveGitHubReviewDetailKeys(
    workspace,
    review,
    isGitHubReviewContext
  ).isGitHubProviderEligible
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
    branch,
    ownerHostId: ownerCopyHostId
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
    checksCacheKey,
    checksRequestCacheKey: checksHeadCacheKey,
    commentsCacheKey,
    isGitHubProviderEligible,
    isGitHubPRCacheTarget,
    prFetchedAt,
    checksFetchedAt,
    commentsFetchedAt,
    cachedComments,
    hostedReviewCreationRequestKey,
    gitStatusInputs,
    gitStatusReadyForPanelContext,
    hasUncommittedChanges,
    remoteStatus,
    unpushedCount,
    eligibilityHeadOidRef,
    publishActionHasUncommittedChanges,
    publishActionRemoteStatus,
    hostedReviewCreation,
    hostedReviewCreateProvider,
    isGitHubReviewContext,
    hostedReviewCreateCopy,
    checksPanelReviewLookupResult,
    checksPanelReviewLookup,
    confirmedReadiness,
    checksPanelHasHardRefreshError,
    activePullRequestGenerationKey,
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
