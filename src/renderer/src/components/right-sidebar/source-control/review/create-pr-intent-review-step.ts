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
import { remoteStepFailedNotice, updatingBranchNotice } from './create-pr-intent-remote-notice'
import type { CreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { SourceControlCreatePrIntentProbes } from './use-create-pr-intent-probes'
import type { SourceControlCreatePrIntentReview } from './use-create-pr-intent-review'

type RemoteStep = Exclude<ReturnType<typeof resolveCreatePrIntentRemoteStep>, 'blocked' | 'none'>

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

/** Create the review, after the one remote step that unblocks it if needed; never merge or rewrite history without an explicit request. */
export async function runCreatePrIntentReviewStep(context: ReviewStepContext): Promise<void> {
  const { setCreatePrIntentNotice, snapshot } = context
  const eligibility = await readEligibility(context)
  if (snapshot.abortIfStale()) {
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
  if (await createReviewIfEligible(context, eligibility)) {
    return
  }
  if (eligibility.blockedReason === 'existing_review') {
    setCreatePrIntentNotice(null)
    return
  }
  const remoteStep = await chooseRemoteStep(context, eligibility)
  if (!remoteStep || !(await runRemoteStep(context, remoteStep))) {
    return
  }
  const updatedEligibility = await readEligibility(context)
  if (snapshot.abortIfStale() || (await createReviewIfEligible(context, updatedEligibility))) {
    return
  }
  // Prefer actionable blocked-reason guidance over a generic stop, including unavailable lookups.
  const blockedNotice = resolveBlockedCreateReviewNoticeMessage(
    updatedEligibility,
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

async function createReviewIfEligible(
  { createHostedReviewForCreatePrIntent, snapshot, token }: ReviewStepContext,
  eligibility: HostedReviewCreationEligibility | null
): Promise<boolean> {
  if (!eligibility || !shouldAttemptCreateHostedReviewForIntent(eligibility)) {
    return false
  }
  await createHostedReviewForCreatePrIntent(token, eligibility)
  // Records a stale run, so its notice is cleared.
  snapshot.abortIfStale()
  return true
}

/** Null when no remote step can be taken for the user; a notice says why unless the run went stale. */
async function chooseRemoteStep(
  {
    allowForcePush = true,
    refreshBranchCompareForCreatePrIntent,
    setCreatePrIntentNotice,
    snapshot,
    token
  }: ReviewStepContext,
  eligibility: HostedReviewCreationEligibility
): Promise<RemoteStep | null> {
  const branchAhead =
    eligibility.blockedReason === 'no_upstream'
      ? await refreshBranchCompareForCreatePrIntent(token)
      : undefined
  if (snapshot.abortIfStale()) {
    return null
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
          ? needsSyncMessage()
          : translate(
              'auto.components.right.sidebar.SourceControl.createPrIntentBranchNotReady',
              'Branch is not ready to create a review yet.'
            )
    })
    return null
  }
  // The branch was rewritten after a click that offered a plain push; rewriting the remote needs Force Push.
  if (remoteStep === 'force_push' && !allowForcePush) {
    setCreatePrIntentNotice({
      tone: 'destructive',
      message:
        resolveBlockedCreateReviewNoticeMessage(eligibility, undefined, snapshot.upstreamStatus) ??
        needsSyncMessage()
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

/** False stops the intent. */
async function runRemoteStep(
  {
    operationTarget,
    refreshBranchCompareForCreatePrIntent,
    runRemoteAction,
    setCreatePrIntentNotice,
    snapshot,
    token
  }: ReviewStepContext,
  remoteStep: RemoteStep
): Promise<boolean> {
  setCreatePrIntentNotice(remoteStepProgressNotice(remoteStep))
  const result = await runRemoteAction(remoteStep, {
    memberProof: snapshot.memberProof,
    target: operationTarget,
    baseRef: token.baseRef
  })
  if (snapshot.abortIfStale() || result.status === 'superseded') {
    return false
  }
  if (result.status !== 'ok') {
    setCreatePrIntentNotice(remoteStepFailedNotice(result))
    return false
  }
  if (!(await snapshot.refreshIntentSnapshot())) {
    return false
  }
  await refreshBranchCompareForCreatePrIntent(token)
  return !snapshot.abortIfStale()
}

// Keep translation keys literal so catalog verification can find them statically.
function remoteStepProgressNotice(remoteStep: RemoteStep): CreatePrIntentNotice {
  switch (remoteStep) {
    case 'publish':
      return {
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentPublishing',
          'Publishing branch…'
        )
      }
    case 'force_push':
      return {
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentForcePushing',
          'Force pushing with lease…'
        )
      }
    case 'fast_forward':
      return updatingBranchNotice()
    case 'push':
      return {
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentPushing',
          'Pushing commits…'
        )
      }
  }
}
