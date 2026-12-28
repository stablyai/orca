import { useCallback, useMemo, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { prChecksCacheSuffix, prCommentsCacheSuffix } from '@/store/github/cache/cache-identity'
import { getGitHubRepoCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import {
  buildChecksPanelEligibilityGitFingerprint,
  readChecksPanelGitStatusSnapshot,
  readChecksPanelPublishActionGitStatus
} from '../refresh/checks-panel-git-status-snapshot'
import { resolveHostedReviewCreationProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-creation-providers'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { hostedReviewBaseLabel } from '#shared/source-control/hosted-review/hosted-review-refs'
import { resolveChecksPanelReviewLookup } from './checks-panel-review-lookup-authority'
import {
  computeChecksPanelConfirmedReadiness,
  isChecksPanelHardErrorCleared,
  type ChecksPanelConfirmedReadiness,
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
import { useTranslate } from '@/i18n/use-translate'
import type { ChecksPanelGroups } from '../panel/panel-groups'

function useCreateFormState(
  {
    workspace: { activeWorktreeId, branch },
    panel: { panelContextKey },
    creation: { createPrPushState, isCreatingPr },
    review: { activeReview, isFolder }
  }: Pick<ChecksPanelGroups, 'workspace' | 'panel' | 'creation' | 'review'>,
  {
    confirmedReadiness: { confirmable, needsPush },
    eligibilityHeadOid,
    baseRef,
    createPrPushFirst
  }: {
    confirmedReadiness: ChecksPanelConfirmedReadiness
    eligibilityHeadOid: string | null
    baseRef: string
    createPrPushFirst: boolean
  }
) {
  // Only Source Control's compare counts commits, so without its answer for this HEAD the form shows.
  const branchCompare = useAppStoreEntry('gitBranchCompareSummaryByWorktree', activeWorktreeId)
  const branchHasNoCommits =
    confirmable &&
    branchCompare?.status === 'ready' &&
    branchCompare.commitsAhead === 0 &&
    branchCompare.headOid !== null &&
    branchCompare.headOid === eligibilityHeadOid &&
    hostedReviewBaseLabel(branchCompare.baseRef) === hostedReviewBaseLabel(baseRef)
  const pushStateHolds =
    createPrPushState?.contextKey === panelContextKey &&
    (isCreatingPr || createPrPushState.headOid === eligibilityHeadOid)
  return {
    branchHasNoCommits,
    // Stays open through a push and its recheck, so typed text and "Creating..." never blink away.
    createFormOpen:
      !isFolder &&
      !activeReview &&
      Boolean(branch) &&
      (isCreatingPr || (confirmable && !branchHasNoCommits)),
    pushBeforeCreate: pushStateHolds ? createPrPushState.pushFirst : createPrPushFirst || needsPush
  }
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
    activeWorktree,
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
  const { panelContextKey } = panel
  const {
    eligibilityFailedRequestKey,
    hardRefreshError,
    hostedReviewCreationSnapshot,
    prGenerationRecords
  } = creation
  const { gitStatusInvalidation, gitStatusSnapshot, remoteStatusInvalidation } = gitStatus
  const { fetchUpstreamStatus, updatePullRequestGenerationRecord } = appStoreActions
  const {
    fallbackGitHubPRNumber,
    hostedReview,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    linkedPR,
    linkedReviewNumber,
    pr,
    prCacheKey,
    prRefreshStateNow,
    prCachedHasPR,
    prNumber
  } = review
  // Select timestamps only to avoid rerunning entry-refresh on unrelated cache mutations.
  const prFetchedAt = useAppStoreKey('prCache', (prCache) =>
    prCacheKey ? prCache[prCacheKey]?.fetchedAt : undefined
  )
  const checksCacheKey =
    repo && prNumber
      ? getGitHubRepoCacheKey(
          repo.path,
          repo.id,
          prChecksCacheSuffix(prNumber, pr?.prRepo),
          settings,
          repo.connectionId,
          repo.executionHostId,
          true
        )
      : ''
  const commentsCacheKey =
    repo && prNumber
      ? getGitHubRepoCacheKey(
          repo.path,
          repo.id,
          prCommentsCacheSuffix(prNumber, pr?.prRepo),
          settings,
          repo.connectionId,
          repo.executionHostId,
          true
        )
      : ''
  const checksFetchedAt = useAppStoreKey('checksCache', (checksCache) =>
    checksCacheKey ? checksCache[checksCacheKey]?.fetchedAt : undefined
  )
  const commentsFetchedAt = useAppStoreKey('commentsCache', (commentsCache) =>
    commentsCacheKey ? commentsCache[commentsCacheKey]?.fetchedAt : undefined
  )

  const contextGitStatus =
    gitStatusSnapshot?.contextKey === panelContextKey ? gitStatusSnapshot : null
  const eligibilityHeadOid = contextGitStatus?.gitIdentity?.head ?? null
  const contextRemoteStatus = contextGitStatus?.remoteStatus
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
          hasUncommittedChanges: contextGitStatus?.hasUncommittedChanges,
          hasUpstream: contextRemoteStatus?.hasUpstream,
          ahead: contextRemoteStatus?.ahead,
          behind: contextRemoteStatus?.behind,
          // Without an upstream no count moves on a commit, so HEAD itself asks for a new verdict.
          unpublishedHead: contextRemoteStatus?.hasUpstream === false ? eligibilityHeadOid : null,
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
  // While Git moves on and the next verdict loads, the form keeps the last one for this context.
  const lastReviewCreation =
    hostedReviewCreationSnapshot?.contextKey === panelContextKey
      ? hostedReviewCreationSnapshot.data
      : null
  const hostedReviewCreateProvider = resolveHostedReviewCreationProvider(
    lastReviewCreation?.provider
  )
  // Only GitHub uses its refresh coordinator; linked reviews disambiguate the provider resolver's null-to-GitHub default.
  const hasNonGitHubLinkedReview =
    activeWorktree?.linkedGitLabMR != null ||
    activeWorktree?.linkedBitbucketPR != null ||
    activeWorktree?.linkedAzureDevOpsPR != null ||
    activeWorktree?.linkedGiteaPR != null
  const isGitHubReviewContext = lastReviewCreation
    ? lastReviewCreation.provider === 'github'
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
    contextKeyMatches: lastReviewCreation !== null,
    eligibility: lastReviewCreation,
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
  const { branchHasNoCommits, createFormOpen, pushBeforeCreate } = useCreateFormState(
    { workspace, panel, creation, review },
    {
      confirmedReadiness,
      eligibilityHeadOid,
      baseRef: lastReviewCreation?.defaultBaseRef ?? '',
      createPrPushFirst
    }
  )
  // Transient failures preserve confirmed composers but cannot open unconfirmed ones.
  const createComposerOpen = createFormOpen && confirmedReadiness.confirmed
  const eligibilityPending =
    hostedReviewCreation === null && eligibilityFailedRequestKey !== hostedReviewCreationRequestKey
  const publishBeforeCreate =
    pushBeforeCreate &&
    (hostedReviewCreation?.blockedReason === 'no_upstream' || remoteStatus?.hasUpstream === false)
  return {
    prFetchedAt,
    checksFetchedAt,
    commentsFetchedAt,
    hostedReviewCreationRequestKey,
    gitStatusInputs,
    gitStatusReadyForPanelContext,
    hasUncommittedChanges,
    remoteStatus,
    eligibilityHeadOidRef,
    publishActionHasUncommittedChanges,
    publishActionRemoteStatus,
    hostedReviewCreation,
    lastReviewCreation,
    eligibilityPending,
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
    pushBeforeCreate,
    publishBeforeCreate,
    handleBranchChangedByPullRequestGeneration,
    prCreationDefaults,
    sourceControlAiActionsVisible,
    branchHasNoCommits,
    createFormOpen,
    createComposerOpen
  }
}

export type ChecksPanelReviewState = ReturnType<typeof useChecksPanelReviewState>
