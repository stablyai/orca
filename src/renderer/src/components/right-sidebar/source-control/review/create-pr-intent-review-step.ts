import { translate } from '@/i18n/i18n'
import { resolveBlockedCreateReviewNoticeMessage } from './source-control-create-review-blocked-action'
import { resolveCreatePrIntentRemoteStep } from '../../../../../../shared/source-control/decisions/source-control-create-review-intent'
import {
  shouldAttemptCreateHostedReviewForIntent,
  type CreatePrIntentRunToken
} from './create-pr-intent-flow'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import type { CreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { SourceControlCreatePrIntentProbes } from './use-create-pr-intent-probes'
import type { SourceControlCreatePrIntentReview } from './use-create-pr-intent-review'

/** Prepare only the remote step needed to unblock eligibility; never merge or rewrite history without an explicit request. */
export async function runCreatePrIntentReviewStep({
  allowForcePush = true,
  createHostedReviewForCreatePrIntent,
  operationTarget,
  readHostedReviewCreationEligibilityForIntent,
  refreshBranchCompareForCreatePrIntent,
  runRemoteAction,
  setCreatePrIntentNotice,
  snapshot,
  token
}: {
  allowForcePush?: boolean
  createHostedReviewForCreatePrIntent: SourceControlCreatePrIntentReview['createHostedReviewForCreatePrIntent']
  operationTarget: SourceControlOperationTarget
  readHostedReviewCreationEligibilityForIntent: SourceControlCreatePrIntentProbes['readHostedReviewCreationEligibilityForIntent']
  refreshBranchCompareForCreatePrIntent: SourceControlCreatePrIntentProbes['refreshBranchCompareForCreatePrIntent']
  runRemoteAction: SourceControlRemoteActionRunner['runRemoteAction']
  setCreatePrIntentNotice: (notice: CreatePrIntentNotice | null) => void
  snapshot: CreatePrIntentRunSnapshot
  token: CreatePrIntentRunToken
}): Promise<void> {
  const { abortIfStale, refreshIntentSnapshot } = snapshot

  let eligibility = await readHostedReviewCreationEligibilityForIntent({
    token,
    hasUncommittedChanges: snapshot.entries.length > 0,
    upstreamStatus: snapshot.upstreamStatus
  })
  if (abortIfStale()) {
    return
  }
  if (!eligibility) {
    setCreatePrIntentNotice({
      tone: 'destructive',
      message: translate(
        'auto.components.right.sidebar.SourceControl.d7492cafce',
        'Could not refresh Source Control. Retry Create PR.'
      )
    })
    return
  }
  if (shouldAttemptCreateHostedReviewForIntent(eligibility)) {
    await createHostedReviewForCreatePrIntent(token, eligibility)
    if (abortIfStale()) {
      return
    }
    return
  }
  if (eligibility.blockedReason === 'existing_review') {
    setCreatePrIntentNotice(null)
    return
  }

  const branchAhead =
    eligibility.blockedReason === 'no_upstream'
      ? await refreshBranchCompareForCreatePrIntent(token)
      : undefined
  if (abortIfStale()) {
    return
  }
  const remoteStep = resolveCreatePrIntentRemoteStep({
    upstreamStatus: snapshot.upstreamStatus,
    hostedReviewCreation: eligibility,
    branchCommitsAhead: branchAhead,
    hasCurrentBranch: Boolean(token.branch)
  })
  if (remoteStep === 'blocked' || remoteStep === 'none') {
    setCreatePrIntentNotice({
      tone: 'muted',
      // Diverged branches require explicit sync; automatic preparation would merge without consent.
      message:
        eligibility.blockedReason === 'needs_sync'
          ? translate(
              'auto.components.right.sidebar.SourceControl.createPrIntentNeedsSync',
              'Sync this branch before creating a review.'
            )
          : translate(
              'auto.components.right.sidebar.SourceControl.createPrIntentBranchNotReady',
              'Branch is not ready to create a review yet.'
            )
    })
    return
  }

  // The branch was rewritten after a click that offered a plain push; rewriting the remote needs Force Push.
  if (remoteStep === 'force_push' && !allowForcePush) {
    setCreatePrIntentNotice({
      tone: 'destructive',
      message:
        resolveBlockedCreateReviewNoticeMessage(eligibility, undefined, snapshot.upstreamStatus) ??
        translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentNeedsSync',
          'Sync this branch before creating a review.'
        )
    })
    return
  }

  setCreatePrIntentNotice({
    tone: 'muted',
    // Keep translation keys literal so catalog verification can find them statically.
    message:
      remoteStep === 'publish'
        ? translate(
            'auto.components.right.sidebar.SourceControl.createPrIntentPublishing',
            'Publishing branch…'
          )
        : remoteStep === 'force_push'
          ? translate(
              'auto.components.right.sidebar.SourceControl.createPrIntentForcePushing',
              'Force pushing with lease…'
            )
          : remoteStep === 'fast_forward'
            ? translate(
                'auto.components.right.sidebar.SourceControl.createPrIntentFastForwarding',
                'Updating branch…'
              )
            : translate(
                'auto.components.right.sidebar.SourceControl.createPrIntentPushing',
                'Pushing commits…'
              )
  })
  const remoteResult = await runRemoteAction(remoteStep, {
    target: operationTarget,
    baseRef: token.baseRef
  })
  if (abortIfStale()) {
    return
  }
  if (remoteResult.status === 'superseded') {
    return
  }
  // Declining Force Push ends preparation quietly; any commit already made stays.
  if (remoteResult.status === 'cancelled') {
    setCreatePrIntentNotice(null)
    return
  }
  if (remoteResult.status !== 'ok') {
    setCreatePrIntentNotice({
      tone: 'destructive',
      message: translate(
        'auto.components.right.sidebar.SourceControl.createPrIntentRemoteFailed',
        'Could not update the remote branch. Retry Create PR.'
      )
    })
    return
  }
  if (!(await refreshIntentSnapshot())) {
    return
  }
  await refreshBranchCompareForCreatePrIntent(token)
  if (abortIfStale()) {
    return
  }
  eligibility = await readHostedReviewCreationEligibilityForIntent({
    token,
    hasUncommittedChanges: snapshot.entries.length > 0,
    upstreamStatus: snapshot.upstreamStatus
  })
  if (abortIfStale()) {
    return
  }
  if (eligibility && shouldAttemptCreateHostedReviewForIntent(eligibility)) {
    await createHostedReviewForCreatePrIntent(token, eligibility)
    if (abortIfStale()) {
      return
    }
    return
  }
  // Prefer actionable blocked-reason guidance over a generic stop, including unavailable lookups.
  const blockedNotice = resolveBlockedCreateReviewNoticeMessage(
    eligibility,
    undefined,
    snapshot.upstreamStatus
  )
  setCreatePrIntentNotice({
    tone: blockedNotice ? 'destructive' : 'muted',
    message:
      blockedNotice ??
      translate(
        'auto.components.right.sidebar.SourceControl.995c5e67ec',
        'Review setup needs attention.'
      )
  })
}
