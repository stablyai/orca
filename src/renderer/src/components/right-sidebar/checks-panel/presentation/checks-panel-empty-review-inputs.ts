import { shouldForcePushWithLeaseForUpstream } from '../../../../../../shared/git/remotes/git-upstream-status'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'
import type {
  ChecksPanelRefreshInput,
  ChecksPanelReviewState,
  ChecksPanelReviewStateInput
} from '../review-state/checks-panel-review-state-model'
import { checksPanelDivergedTwins } from './checks-panel-empty-state'
import type { ChecksPanelEmptyContentModel } from './empty-content-props'

export function checksPanelEmptyRefreshInput({
  checksPanelHasHardRefreshError,
  hardRefreshError,
  isGitHubReviewContext,
  prRefreshState
}: Pick<
  ChecksPanelEmptyContentModel,
  'checksPanelHasHardRefreshError' | 'hardRefreshError' | 'isGitHubReviewContext' | 'prRefreshState'
>): ChecksPanelRefreshInput | undefined {
  if (!isGitHubReviewContext) {
    return undefined
  }
  // Keep GitHub hard errors sticky so retry state cannot briefly restore the composer.
  if (checksPanelHasHardRefreshError && hardRefreshError) {
    return { status: 'error', errorType: hardRefreshError.errorType }
  }
  return prRefreshState
    ? {
        status: prRefreshState.status,
        errorType: prRefreshState.errorType,
        skippedReason: prRefreshState.skippedReason,
        nextAutoRetryAt: prRefreshState.nextAutoRetryAt,
        retryDisabledUntil: prRefreshState.retryDisabledUntil
      }
    : undefined
}

function emptyGitStatusPhase({
  gitStatusInputs,
  gitStatusProbeErrorContextKey,
  panelContextKey
}: Pick<
  ChecksPanelEmptyContentModel,
  'gitStatusInputs' | 'gitStatusProbeErrorContextKey' | 'panelContextKey'
>): 'loading' | 'ready' | 'error' {
  if (gitStatusInputs.hasUncommittedChanges !== undefined) {
    return 'ready'
  }
  return gitStatusProbeErrorContextKey === panelContextKey ? 'error' : 'loading'
}

export function checksPanelEmptyReviewStateInput(
  model: Pick<
    ChecksPanelEmptyContentModel,
    | 'branch'
    | 'checksPanelReviewLookup'
    | 'checksPanelReviewLookupResult'
    | 'confirmedReadiness'
    | 'gitStatusInputs'
    | 'gitStatusProbeErrorContextKey'
    | 'hostedReviewCreateCopy'
    | 'hostedReviewCreateProvider'
    | 'hostedReviewCreation'
    | 'orcaRebase'
    | 'panelContextKey'
    | 'publishActionRemoteStatus'
  >,
  {
    operationLabel,
    reviewCopy,
    refresh,
    pushTarget
  }: {
    operationLabel: string | null
    reviewCopy: { reviewLabel: string; shortLabel: string }
    refresh: ChecksPanelRefreshInput | undefined
    pushTarget: GitPushTarget | undefined
  }
): ChecksPanelReviewStateInput {
  return {
    operationLabel,
    reviewLabel: reviewCopy.reviewLabel,
    reviewShortLabel: reviewCopy.shortLabel,
    providerName: model.hostedReviewCreateCopy.providerName,
    isGitHubProvider: model.hostedReviewCreateProvider === 'github',
    reviewLookup: model.checksPanelReviewLookup,
    openReviewUrl: model.checksPanelReviewLookupResult.openReviewUrl,
    eligibilityBlockedReason: model.hostedReviewCreation?.blockedReason,
    // Preserved-composer mode uses confirmed readiness rather than the live create gate.
    confirmedReadiness: model.confirmedReadiness.confirmed,
    confirmedNeedsPush: model.confirmedReadiness.needsPush,
    refresh,
    gitStatusPhase: emptyGitStatusPhase(model),
    hasUpstream: model.publishActionRemoteStatus?.hasUpstream,
    hasCurrentBranch: Boolean(model.branch),
    requiresForcePushWithLease: shouldForcePushWithLeaseForUpstream(
      model.publishActionRemoteStatus
    ),
    divergedTwins: checksPanelDivergedTwins(
      model.publishActionRemoteStatus,
      model.orcaRebase,
      model.branch,
      pushTarget
    )
  }
}

export function checksPanelEmptyReviewActions(
  reviewState: ChecksPanelReviewState,
  refreshFailure: string | null,
  canPublishBranch: boolean
) {
  const retryIsRefresh = reviewState.recovery.includes('refresh')
  const showRetryOrRefresh =
    Boolean(refreshFailure) || reviewState.recovery.includes('retry') || retryIsRefresh
  const showOpenReview =
    reviewState.recovery.includes('open_review') && Boolean(reviewState.openReviewUrl)
  const showSyncBranch = reviewState.workflowAction === 'sync_branch'
  const showPullBranch = reviewState.workflowAction === 'pull_branch'
  // Pull path keeps Force Push as the outline alternative.
  const showForcePushBranch = reviewState.workflowAction === 'force_push_branch' || showPullBranch
  return {
    retryIsRefresh,
    showRetryOrRefresh,
    showOpenReview,
    showSyncBranch,
    showPullBranch,
    showForcePushBranch,
    // Keep recovery actions independent so preserved composers still expose Retry after transient failures.
    showRow:
      canPublishBranch ||
      showSyncBranch ||
      showForcePushBranch ||
      showOpenReview ||
      showRetryOrRefresh
  }
}
