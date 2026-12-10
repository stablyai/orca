import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobileHostedReviewEligibilityReply } from './hosted-review-reply-schema'
import { supportsHostedReviewCreation } from '../../../../../src/shared/source-control/hosted-review/hosted-review-creation-providers'
import { resolveCreateReviewIntentEligibility } from '../../../../../src/shared/source-control/decisions/source-control-create-review-intent'
import { hostedReviewCopy } from './hosted-review-copy'
import { getMobilePrCreateBlockMessage } from './mobile-pr-create'

export type MobileCreatePrEligibilityState =
  | { kind: 'idle' }
  | { kind: 'loading'; eligibility: MobileHostedReviewEligibilityReply | null }
  | { kind: 'ready'; eligibility: MobileHostedReviewEligibilityReply }
  | { kind: 'error' }

export type MobileCreatePrAction = {
  visible: boolean
  label: string
  /** "pull request" or "merge request", for labels that name the review. */
  reviewLabel: string
  /** The branch can enter Create PR, though it may be briefly disabled while busy or reloading. */
  eligible?: true
  disabled: boolean
  hint?: string
  loading: boolean
  pushFirst: boolean
  onPress: () => void
}

export type MobileCreatePrPrepareInputs = Omit<
  Parameters<typeof resolveCreateReviewIntentEligibility>[0],
  'hostedReviewCreation'
>

export type BuildMobileCreatePrActionArgs = {
  branch: string | null | undefined
  eligibilityState: MobileCreatePrEligibilityState
  busyAction: string | null
  // What desktop's intent rule needs to know the branch can be prepared (commit, publish, sync).
  prepareInputs?: MobileCreatePrPrepareInputs
  onCreatePr: (pushFirst: boolean) => void
}

const BUSY_ACTIONS = new Set(['create-pr', 'push-create-pr'])

function hiddenAction(
  onPress: () => void,
  t: Translate
): Omit<MobileCreatePrAction, 'reviewLabel'> {
  return {
    visible: false,
    label: t('sourceControl.createPrAction.createPullRequest', 'Create Pull Request'),
    disabled: true,
    loading: false,
    pushFirst: false,
    onPress
  }
}

export function buildMobileCreatePrAction(
  args: BuildMobileCreatePrActionArgs,
  t: Translate
): MobileCreatePrAction {
  const eligibility =
    args.eligibilityState.kind === 'ready' || args.eligibilityState.kind === 'loading'
      ? args.eligibilityState.eligibility
      : null
  return {
    ...buildCreatePrActionState(args, t),
    reviewLabel: hostedReviewCopy(eligibility?.provider, t).reviewLabel
  }
}

function buildCreatePrActionState(
  {
    branch,
    eligibilityState,
    busyAction,
    prepareInputs,
    onCreatePr
  }: BuildMobileCreatePrActionArgs,
  t: Translate
): Omit<MobileCreatePrAction, 'reviewLabel'> {
  const noop = () => {}
  if (!branch || eligibilityState.kind === 'idle') {
    return hiddenAction(noop, t)
  }
  if (eligibilityState.kind === 'error') {
    return {
      visible: true,
      label: t('sourceControl.createPrAction.statusUnavailable', 'Review status unavailable'),
      disabled: true,
      loading: false,
      pushFirst: false,
      onPress: noop
    }
  }
  const eligibility = eligibilityState.eligibility
  if (!eligibility) {
    return {
      visible: true,
      label: t('sourceControl.createPrAction.checkingStatus', 'Checking review status…'),
      disabled: true,
      loading: true,
      pushFirst: false,
      onPress: noop
    }
  }
  if (eligibility.requiresExplicitCheck) {
    const disabled = busyAction !== null || eligibilityState.kind === 'loading'
    return {
      visible: true,
      eligible: true,
      label: t('sourceControl.createPrAction.createPullRequest', 'Create Pull Request'),
      disabled,
      loading: busyAction !== null && BUSY_ACTIONS.has(busyAction),
      pushFirst: false,
      onPress: disabled ? noop : () => onCreatePr(false)
    }
  }
  // Mirror the desktop provider gate; do not depend on hosts supplying hidden blocked reasons.
  if (!supportsHostedReviewCreation(eligibility.provider)) {
    return {
      visible: true,
      label: t(
        'sourceControl.createPrAction.providerUnavailable',
        'Review creation unavailable for this provider'
      ),
      disabled: true,
      loading: false,
      pushFirst: false,
      onPress: noop
    }
  }
  const copy = hostedReviewCopy(eligibility.provider, t)
  const label = t('sourceControl.createPrAction.createReview', 'Create {{titleLabel}}', {
    titleLabel: copy.titleLabel
  })
  // Busy workflows no-op; disable the action rather than expose an inert button.
  const busy = busyAction !== null
  const loading = busyAction !== null && BUSY_ACTIONS.has(busyAction)
  // Retain stale chrome during reload, but never create from its outdated eligibility.
  const stale = eligibilityState.kind === 'loading'
  const pushFirst = eligibility.blockedReason === 'needs_push'

  // Desktop's intent rule: a branch Create PR can commit, publish or sync is enterable; the gate rechecks before create.
  const preparable =
    prepareInputs !== undefined &&
    resolveCreateReviewIntentEligibility({ ...prepareInputs, hostedReviewCreation: eligibility })
      .eligible
  if (eligibility.canCreate || pushFirst || preparable) {
    const disabled = busy || stale
    return {
      visible: true,
      eligible: true,
      label,
      disabled,
      loading,
      pushFirst,
      // Disabled descriptors must have no live handler that can act against stale state.
      onPress: disabled ? noop : () => onCreatePr(pushFirst)
    }
  }

  const hint =
    getMobilePrCreateBlockMessage(
      {
        provider: eligibility.provider,
        base: eligibility.defaultBaseRef || 'main',
        title: eligibility.title || branch,
        body: eligibility.body || '',
        canCreate: false,
        blockedReason: eligibility.blockedReason,
        nextAction: eligibility.nextAction,
        reviewLookupOutcome: eligibility.reviewLookupOutcome
      },
      t
    ) ??
    t('sourceControl.prCreate.notReady', 'This branch is not ready for a {{reviewLabel}} yet.', {
      reviewLabel: copy.reviewLabel
    })

  return {
    visible: true,
    label,
    disabled: true,
    hint,
    loading,
    pushFirst: false,
    onPress: noop
  }
}
