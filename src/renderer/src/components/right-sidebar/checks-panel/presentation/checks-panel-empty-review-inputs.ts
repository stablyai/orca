import { shouldForcePushWithLeaseForUpstream } from '../../../../../../shared/git/remotes/git-upstream-status'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'
import type {
  ChecksPanelRefreshInput,
  ChecksPanelReviewState,
  ChecksPanelReviewStateInput
} from '../review-state/checks-panel-review-state-model'
import { checksPanelDivergedTwins } from './checks-panel-empty-state'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function checksPanelEmptyRefreshInput({
  creation: { hardRefreshError },
  review: { prRefreshState },
  eligibility: { checksPanelHasHardRefreshError, isGitHubReviewContext }
}: Pick<ChecksPanelGroups, 'creation' | 'review' | 'eligibility'>):
  | ChecksPanelRefreshInput
  | undefined {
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
  panel: { panelContextKey },
  gitStatus: { gitStatusProbeErrorContextKey },
  eligibility: { gitStatusInputs }
}: Pick<ChecksPanelGroups, 'panel' | 'gitStatus' | 'eligibility'>): 'loading' | 'ready' | 'error' {
  if (gitStatusInputs.hasUncommittedChanges !== undefined) {
    return 'ready'
  }
  return gitStatusProbeErrorContextKey === panelContextKey ? 'error' : 'loading'
}

export function checksPanelEmptyReviewStateInput(
  groups: Pick<ChecksPanelGroups, 'workspace' | 'panel' | 'gitStatus' | 'eligibility'>,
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
  const { branch } = groups.workspace
  const { eligibility } = groups
  return {
    operationLabel,
    reviewLabel: reviewCopy.reviewLabel,
    reviewShortLabel: reviewCopy.shortLabel,
    providerName: eligibility.hostedReviewCreateCopy.providerName,
    isGitHubProvider: eligibility.hostedReviewCreateProvider === 'github',
    reviewLookup: eligibility.checksPanelReviewLookup,
    openReviewUrl: eligibility.checksPanelReviewLookupResult.openReviewUrl,
    eligibilityBlockedReason: eligibility.hostedReviewCreation?.blockedReason,
    // Preserved-composer mode uses confirmed readiness rather than the live create gate.
    confirmedReadiness: eligibility.confirmedReadiness.confirmed,
    confirmedNeedsPush: eligibility.confirmedReadiness.needsPush,
    branchHasNoCommits: eligibility.branchHasNoCommits,
    eligibilityPending: eligibility.eligibilityPending,
    refresh,
    gitStatusPhase: emptyGitStatusPhase(groups),
    hasUpstream: eligibility.publishActionRemoteStatus?.hasUpstream,
    hasCurrentBranch: Boolean(branch),
    requiresForcePushWithLease: shouldForcePushWithLeaseForUpstream(
      eligibility.publishActionRemoteStatus
    ),
    divergedTwins: checksPanelDivergedTwins(
      eligibility.publishActionRemoteStatus,
      groups.gitStatus.orcaRebase,
      branch,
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
