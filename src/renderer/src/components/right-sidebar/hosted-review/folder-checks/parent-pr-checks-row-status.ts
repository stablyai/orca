import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { CheckStatus } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getCheckCounts } from '@/components/github/pr-check-counts'
import { translate } from '@/i18n/i18n'
import type {
  ParentPrChecksGroupKey,
  ParentPrChecksRefreshOutcome,
  ParentPrChecksRowStatus
} from './parent-pr-checks-row-types'

export function classifyParentPrChecksRowStatus({
  isUnavailable,
  review,
  hasCacheEntry,
  outcome,
  hasFallbackReview
}: {
  isUnavailable: boolean
  review: HostedReviewInfo | null | undefined
  hasCacheEntry: boolean
  outcome: ParentPrChecksRefreshOutcome | undefined
  hasFallbackReview: boolean
}): ParentPrChecksRowStatus {
  if (isUnavailable) {
    return 'unsupported'
  }
  if (outcome?.kind === 'loading') {
    return review ? classifyKnownReviewStatus(review) : 'loading'
  }
  if (review) {
    return classifyKnownReviewStatus(review)
  }
  if (outcome?.kind === 'error') {
    return 'refreshError'
  }
  if (hasFallbackReview) {
    return 'linkedDetailsUnavailable'
  }
  if (outcome?.kind === 'unavailable') {
    return 'unavailable'
  }
  if (outcome?.kind === 'no-review') {
    return 'noReview'
  }
  return hasCacheEntry ? 'notFetched' : 'notFetched'
}

export function classifyKnownReviewStatus(review: HostedReviewInfo): ParentPrChecksRowStatus {
  if (review.provider === 'unsupported') {
    return 'unsupported'
  }
  if (review.mergeable === 'CONFLICTING') {
    return 'conflict'
  }
  if (review.state === 'merged') {
    return 'merged'
  }
  if (review.state === 'closed') {
    return 'closed'
  }
  if (review.state === 'draft') {
    return 'draft'
  }
  const outcome = getProviderChecksOutcome(review.checksSummary, review.status)
  if (outcome === 'cancelled') {
    return 'cancelled'
  }
  if (outcome === 'failure') {
    return 'failing'
  }
  if (outcome === 'pending') {
    return 'pending'
  }
  if (outcome === 'success') {
    return 'success'
  }
  return 'neutral'
}

export function groupForRowStatus(status: ParentPrChecksRowStatus): ParentPrChecksGroupKey {
  switch (status) {
    case 'failing':
    case 'conflict':
    case 'closed':
    case 'linkedDetailsUnavailable':
    case 'refreshError':
      return 'needsAttention'
    case 'pending':
      return 'pending'
    case 'merged':
      return 'merged'
    case 'success':
      return 'passing'
    case 'cancelled':
    case 'draft':
    case 'neutral':
      return 'draftOrNoChecks'
    case 'noReview':
      return 'noPr'
    case 'notFetched':
    case 'loading':
    case 'unsupported':
    case 'unavailable':
      return 'unavailable'
  }
}

export function getRowCheckTone(
  status: ParentPrChecksRowStatus,
  review: HostedReviewInfo | null | undefined
): CheckStatus | 'cancelled' {
  if (
    ['failing', 'conflict', 'closed', 'linkedDetailsUnavailable', 'refreshError'].includes(status)
  ) {
    return 'failure'
  }
  if (status === 'pending' || status === 'loading') {
    return 'pending'
  }
  if (status === 'success' || status === 'merged') {
    return 'success'
  }
  return status === 'cancelled' ? 'cancelled' : (review?.status ?? 'neutral')
}

export function getRowSummary(
  status: ParentPrChecksRowStatus,
  review: HostedReviewInfo | null | undefined,
  checks: readonly PRCheckDetail[]
): string {
  const count = status === 'failing' || status === 'pending' ? getCheckCounts(checks)[status] : 0
  if (count > 0) {
    return status === 'failing'
      ? translate(
          'auto.components.rightSidebar.parentPrChecks.rowSummary.failingCount',
          '{{value0}} failing',
          { value0: count }
        )
      : translate(
          'auto.components.rightSidebar.parentPrChecks.rowSummary.pendingCount',
          '{{value0}} pending',
          { value0: count }
        )
  }
  switch (status) {
    case 'cancelled':
      return translate('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
    case 'failing':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.checksFailing',
        'Checks failing'
      )
    case 'conflict':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.mergeConflicts',
        'Merge conflicts'
      )
    case 'pending':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.checksPending',
        'Checks pending'
      )
    case 'success':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.checksPassing',
        'Checks passing'
      )
    case 'merged':
      return translate('auto.components.rightSidebar.parentPrChecks.rowSummary.merged', 'Merged')
    case 'closed':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.closedWithoutMerge',
        'Closed without merge'
      )
    case 'draft':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.draftReview',
        'Draft review'
      )
    case 'neutral':
      return review
        ? translate(
            'auto.components.rightSidebar.parentPrChecks.rowSummary.noCheckSignal',
            'No check signal'
          )
        : translate(
            'auto.components.rightSidebar.parentPrChecks.rowSummary.reviewUnavailable',
            'Review status unavailable'
          )
    case 'noReview':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.noPrLinked',
        'No PR linked'
      )
    case 'linkedDetailsUnavailable':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.detailsUnavailable',
        'Review details unavailable'
      )
    case 'refreshError':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.refreshFailed',
        'Refresh failed'
      )
    case 'loading':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.checking',
        'Checking review status…'
      )
    case 'notFetched':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.notFetched',
        'Status not fetched yet'
      )
    case 'unavailable':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.reviewUnavailable',
        'Review status unavailable'
      )
    case 'unsupported':
      return translate(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.unavailableWorktree',
        'Unavailable for this worktree'
      )
  }
}
