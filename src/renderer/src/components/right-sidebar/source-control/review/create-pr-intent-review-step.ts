import { translate } from '@/i18n/i18n'
import type { HostedReviewCreationEligibility } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { resolveBlockedCreateReviewNoticeMessage } from './source-control-create-review-blocked-action'
import { resolveCreatePrIntentRemoteStep } from '#shared/source-control/decisions/source-control-create-review-intent'
import {
  shouldAttemptCreateHostedReviewForIntent,
  type CreatePrIntentRunToken
} from './create-pr-intent-flow'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import {
  remoteStepFailedNotice,
  remoteStepProgressNotice,
  type CreatePrIntentRemoteStep
} from './create-pr-intent-notices'
import type { CreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { SourceControlCreatePrIntentProbes } from './use-create-pr-intent-probes'
import type { SourceControlCreatePrIntentReview } from './use-create-pr-intent-review'

type ReviewStepContext = {
  allowForcePush?: boolean
  createHostedReviewForCreatePrIntent: SourceControlCreatePrIntentReview['createHostedReviewForCreatePrIntent']
  operationTarget: SourceControlOperationTarget
  readHostedReviewCreationEligibilityForIntent: SourceControlCreatePrIntentProbes['readHostedReviewCreationEligibilityForIntent']
  refreshBranchCompareForCreatePrIntent: SourceControlCreatePrIntentProbes['refreshBranchCompareForCreatePrIntent']
  runRemoteAction: SourceControlRemoteActionRunner['runRemoteAction']
  setCreatePrIntentNotice: (notice: CreatePrIntentNotice | null) => void
  snapshot: CreatePrIntentRunSnapshot
  token: CreatePrIntentRunToken
}

/**
 * Create the review, after the one remote step that unblocks it if needed; never merge or rewrite history without an explicit request.
 * Every wait stays here: an async helper would yield between a stale check and the step it guards.
 */
export async function runCreatePrIntentReviewStep(context: ReviewStepContext): Promise<void> {
  const { setCreatePrIntentNotice: setNotice, snapshot, token } = context
  const { abortIfStale, refreshIntentSnapshot } = snapshot

  const eligibility = await readEligibility(context)
  if (abortIfStale()) {
    return
  }
  if (!eligibility) {
    setNotice({
      tone: 'destructive',
      message: translate(
        'auto.components.right.sidebar.SourceControl.d7492cafce',
        'Could not refresh Source Control. Retry Create PR.'
      )
    })
    return
  }
  if (shouldAttemptCreateHostedReviewForIntent(eligibility)) {
    await context.createHostedReviewForCreatePrIntent(token, eligibility)
    // Records a stale run, so its notice is cleared.
    abortIfStale()
    return
  }
  if (eligibility.blockedReason === 'existing_review') {
    setNotice(null)
    return
  }

  const branchAhead =
    eligibility.blockedReason === 'no_upstream'
      ? await context.refreshBranchCompareForCreatePrIntent(token)
      : undefined
  if (abortIfStale()) {
    return
  }
  const remoteStep = chooseRemoteStep(context, eligibility, branchAhead)
  if (!remoteStep) {
    return
  }

  setNotice(remoteStepProgressNotice(remoteStep))
  const result = await context.runRemoteAction(remoteStep, {
    memberProof: snapshot.memberProof,
    target: context.operationTarget,
    baseRef: token.baseRef
  })
  if (abortIfStale() || result.status === 'superseded') {
    return
  }
  if (result.status !== 'ok') {
    setNotice(remoteStepFailedNotice(result))
    return
  }
  if (!(await refreshIntentSnapshot())) {
    return
  }
  await context.refreshBranchCompareForCreatePrIntent(token)
  if (abortIfStale()) {
    return
  }

  const updatedEligibility = await readEligibility(context)
  if (abortIfStale()) {
    return
  }
  if (updatedEligibility && shouldAttemptCreateHostedReviewForIntent(updatedEligibility)) {
    await context.createHostedReviewForCreatePrIntent(token, updatedEligibility)
    abortIfStale()
    return
  }
  // Prefer actionable blocked-reason guidance over a generic stop, including unavailable lookups.
  const blockedNotice = resolveBlockedCreateReviewNoticeMessage(
    updatedEligibility,
    undefined,
    snapshot.upstreamStatus
  )
  setNotice({
    tone: blockedNotice ? 'destructive' : 'muted',
    message:
      blockedNotice ??
      translate(
        'auto.components.right.sidebar.SourceControl.995c5e67ec',
        'Review setup needs attention.'
      )
  })
}

function readEligibility({
  readHostedReviewCreationEligibilityForIntent,
  snapshot,
  token
}: ReviewStepContext): Promise<HostedReviewCreationEligibility | null> {
  return readHostedReviewCreationEligibilityForIntent({
    token,
    hasUncommittedChanges: snapshot.entries.length > 0,
    upstreamStatus: snapshot.upstreamStatus
  })
}

/** Null when no remote step can be taken for the user; a notice says why. */
function chooseRemoteStep(
  { allowForcePush = true, setCreatePrIntentNotice, snapshot, token }: ReviewStepContext,
  eligibility: HostedReviewCreationEligibility,
  branchCommitsAhead: number | undefined
): CreatePrIntentRemoteStep | null {
  const remoteStep = resolveCreatePrIntentRemoteStep({
    upstreamStatus: snapshot.upstreamStatus,
    hostedReviewCreation: eligibility,
    branchCommitsAhead,
    hasCurrentBranch: Boolean(token.branch)
  })
  // The branch was rewritten after a click that offered a plain push; rewriting the remote needs Force Push.
  // So does a rebase that may have changed the commits' text.
  if (
    (remoteStep === 'force_push' && !allowForcePush) ||
    (remoteStep === 'blocked' && snapshot.upstreamStatus?.orcaRebasedUpstream)
  ) {
    setCreatePrIntentNotice({
      tone: 'destructive',
      message:
        resolveBlockedCreateReviewNoticeMessage(eligibility, undefined, snapshot.upstreamStatus) ??
        needsSyncMessage()
    })
    return null
  }
  if (remoteStep === 'blocked' || remoteStep === 'none') {
    setCreatePrIntentNotice({
      tone: 'muted',
      // Diverged branches require explicit sync; automatic preparation would merge without consent.
      message:
        eligibility.blockedReason === 'needs_sync'
          ? needsSyncMessage()
          : translate(
              'auto.components.right.sidebar.SourceControl.createPrIntentBranchNotReady',
              'Branch is not ready to create a review yet.'
            )
    })
    return null
  }
  return remoteStep
}

function needsSyncMessage(): string {
  return translate(
    'auto.components.right.sidebar.SourceControl.createPrIntentNeedsSync',
    'Sync this branch before creating a review.'
  )
}
