import type {
  MobileHostedReviewPrefill as MobilePrPrefill,
  MobileHostedReviewCreateOutcome as MobilePrCreateOutcome
} from './mobile-hosted-review-service'

import { translate, type Translate } from '../../../i18n/mobile-i18n'
import { isHostedReviewCreateEligibilityConfirmable } from '#shared/source-control/hosted-review/hosted-review-create-confirmation'
import { hostedReviewCopy } from './hosted-review-copy'

export function getMobilePrCreateSuccessWarning(
  outcome: Extract<MobilePrCreateOutcome, { ok: true }>,
  provider: MobilePrPrefill['provider']
): string | undefined {
  const copy = hostedReviewCopy(provider, translate)
  if (outcome.existing) {
    return outcome.number && provider !== 'gitlab'
      ? translate(
          'sourceControl.prCreate.existingNumber',
          '{{titleLabel}} #{{number}} is already open.',
          { titleLabel: copy.titleLabel, number: outcome.number }
        )
      : translate('sourceControl.prCreate.existing', '{{titleLabel}} is already open.', {
          titleLabel: `${copy.titleLabel}${outcome.number ? ` !${outcome.number}` : ''}`
        })
  }
  if (outcome.linkError) {
    return translate(
      'sourceControl.prCreate.createdNotRefreshed',
      '{{titleLabel}} created, but Orca could not refresh it yet.',
      { titleLabel: copy.titleLabel }
    )
  }
  return undefined
}

export function getMobilePrCreateBlockMessage(
  prefill: MobilePrPrefill,
  t: Translate
): string | null {
  const copy = hostedReviewCopy(prefill.provider, t)
  // Hosts older than reviewLookupOutcome cannot prove no review exists, and mobile has no lookup of its own.
  const reviewLookupKnown = prefill.reviewLookupOutcome !== undefined
  if (
    reviewLookupKnown &&
    isHostedReviewCreateEligibilityConfirmable({
      eligibility: prefill,
      reviewLookup: 'unknown',
      hasHardRefreshError: false
    })
  ) {
    return null
  }
  if (
    prefill.reviewLookupOutcome === 'unavailable' ||
    (!reviewLookupKnown && (prefill.canCreate === true || prefill.blockedReason === 'needs_push'))
  ) {
    return t(
      'sourceControl.prCreate.lookupUnconfirmed',
      'Orca could not confirm whether this branch already has a {{reviewLabel}}. Try again in a moment.',
      { reviewLabel: copy.reviewLabel }
    )
  }
  switch (prefill.blockedReason) {
    case 'dirty':
      return t(
        'sourceControl.prCreate.dirty',
        'Commit changes before creating a {{reviewLabel}}.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'detached_head':
      return t(
        'sourceControl.prCreate.detachedHead',
        'Check out a branch before creating a {{reviewLabel}}.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'default_branch':
      return t(
        'sourceControl.prCreate.defaultBranch',
        'Switch to a feature branch before creating a {{reviewLabel}}.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'no_upstream':
      return t(
        'sourceControl.prCreate.noUpstream',
        'Publish commits before creating a {{reviewLabel}}.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'needs_sync':
      return t(
        'sourceControl.prCreate.needsSync',
        'Sync this branch before creating a {{reviewLabel}}.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'auth_required':
      return t(
        'sourceControl.prCreate.authRequired',
        'Authenticate before creating a {{reviewLabel}}.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'unsupported_provider':
      return prefill.provider === 'gitlab'
        ? t(
            'sourceControl.prCreate.unsupportedMergeRequests',
            'Creating merge requests is not supported for this repo.'
          )
        : t(
            'sourceControl.prCreate.unsupportedPullRequests',
            'Creating pull requests is not supported for this repo.'
          )
    case 'existing_review':
      return t(
        'sourceControl.prCreate.existingReview',
        'A {{reviewLabel}} already exists for this branch.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'fork_head_unsupported':
      return t(
        'sourceControl.prCreate.forkHeadUnsupported',
        'Creating a {{reviewLabel}} from this fork is not supported.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'base_not_on_remote':
      return t(
        'sourceControl.prCreate.baseNotOnRemote',
        'Push the base branch before creating a {{reviewLabel}}.',
        { reviewLabel: copy.reviewLabel }
      )
    case 'needs_push':
    case null:
    case undefined:
      return t(
        'sourceControl.prCreate.notReady',
        'This branch is not ready for a {{reviewLabel}} yet.',
        { reviewLabel: copy.reviewLabel }
      )
    default:
      // Accept future desktop blocked reasons while remaining safely blocked.
      return t(
        'sourceControl.prCreate.notReady',
        'This branch is not ready for a {{reviewLabel}} yet.',
        { reviewLabel: copy.reviewLabel }
      )
  }
}
