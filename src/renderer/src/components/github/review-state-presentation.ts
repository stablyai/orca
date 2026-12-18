import {
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon
} from 'lucide-react'
import type {
  CheckStatus,
  ProviderCheckSummary
} from '../../../../shared/github/pull-requests/pull-request-types'
import {
  getProviderChecksOutcome,
  type CheckPresentationOutcome
} from '../../../../shared/source-control/checks/provider-check-summary'
import type { HostedReviewState } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'

/** Every review surface renders state from here; `unknown` means we have a number but no fetched state. */
export type ReviewStateForDisplay = HostedReviewState | 'unknown' | null | undefined

export type ReviewIconToneInput = {
  state?: HostedReviewState
  inMergeQueue?: boolean
  status?: CheckStatus
  checksSummary?: ProviderCheckSummary
}

/** Also the tone for an open issue, which reads the same as an open review. */
export const OPEN_REVIEW_STATE_TONE =
  'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'

/** Also the tone for an issue closed as completed. */
export const MERGED_REVIEW_STATE_TONE =
  'border-purple-500/30 bg-purple-500/10 text-purple-600 dark:text-purple-300'

/** Also the tone for an issue closed as not planned or duplicate. */
export const DRAFT_REVIEW_STATE_TONE =
  'border-slate-500/30 bg-slate-500/10 text-slate-600 dark:text-slate-300'

export const CLOSED_REVIEW_STATE_TONE =
  'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300'

export const QUEUED_REVIEW_STATE_TONE =
  'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300'

export function getReviewStateTone(state: ReviewStateForDisplay, inMergeQueue?: boolean): string {
  if (state === 'merged') {
    return MERGED_REVIEW_STATE_TONE
  }
  if (state === 'draft') {
    return DRAFT_REVIEW_STATE_TONE
  }
  if (state === 'closed') {
    return CLOSED_REVIEW_STATE_TONE
  }
  if (state === 'open') {
    return inMergeQueue ? QUEUED_REVIEW_STATE_TONE : OPEN_REVIEW_STATE_TONE
  }
  return 'border-border bg-background text-muted-foreground'
}

// Encode state in the glyph too; failing checks must not make a draft PR look closed.
export function getReviewStateIcon(
  state: ReviewStateForDisplay,
  inMergeQueue?: boolean
): LucideIcon | null {
  if (state === 'merged') {
    return GitMerge
  }
  if (state === 'closed') {
    return GitPullRequestClosed
  }
  if (state === 'draft') {
    return GitPullRequestDraft
  }
  if (state === 'open' && inMergeQueue) {
    return GitPullRequestArrow
  }
  return null
}

// Open reviews take check tones; draft/closed/merged keep state tones, and unconfirmed stateless rows flag problems only.
export function getReviewChecksTone(status: CheckPresentationOutcome | undefined): string | null {
  if (status === 'failure') {
    return 'text-rose-600/90 dark:text-rose-400/90'
  }
  if (status === 'pending') {
    return 'text-amber-700/90 dark:text-amber-500/85'
  }
  if (status === 'success') {
    return 'text-emerald-600 dark:text-emerald-500/80'
  }
  return status === 'cancelled' ? 'text-muted-foreground/80 dark:text-muted-foreground/75' : null
}

export function getCheckTone(review: ReviewIconToneInput): string | null {
  if (
    (review.state && review.state !== 'open') ||
    (review.state === 'open' && review.inMergeQueue) ||
    (!review.state && review.status === 'success')
  ) {
    return null
  }
  return getReviewChecksTone(
    review.status ? getProviderChecksOutcome(review.checksSummary, review.status) : undefined
  )
}

export function getStateTone(state: HostedReviewState | undefined, inMergeQueue?: boolean): string {
  if (state === 'merged') {
    return 'text-purple-600/70 dark:text-purple-400/80'
  }
  if (state === 'open') {
    return inMergeQueue
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-emerald-600 dark:text-emerald-500/80'
  }
  return 'text-muted-foreground/80 dark:text-muted-foreground/75'
}

export function getReviewIconTone(
  review: ReviewIconToneInput,
  { showChecks = true }: { showChecks?: boolean } = {}
): string {
  return (
    (showChecks ? getCheckTone(review) : null) ?? getStateTone(review.state, review.inMergeQueue)
  )
}
