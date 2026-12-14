import type React from 'react'
import { createElement } from 'react'
import { GitMerge } from 'lucide-react'
import type { HostedReviewProvider } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { ReviewMergeQueueEntry } from '../../../../shared/github/pull-requests/merge/review-merge-queue-entry'
import { cn } from '@/lib/class-names'
import {
  MergeQueueIcon,
  PullRequestIcon
} from '@/components/sidebar/workspace-card/identity/worktree-card-glyphs'
import {
  getReviewIconTone,
  getReviewStateIcon,
  type ReviewIconToneInput
} from './review-state-presentation'

export type ReviewIconReview = ReviewIconToneInput & {
  provider?: HostedReviewProvider
  mergeQueueEntry?: ReviewMergeQueueEntry | null
}

export function ReviewIcon({
  review,
  className,
  variant = 'provider',
  showChecks = true,
  'aria-hidden': ariaHidden
}: {
  review: ReviewIconReview
  className?: string
  variant?: 'provider' | 'generic'
  showChecks?: boolean
  'aria-hidden'?: React.AriaAttributes['aria-hidden']
}): React.JSX.Element {
  if (review.state === 'open' && review.mergeQueueEntry) {
    return createElement(MergeQueueIcon, {
      className: cn(
        className,
        review.mergeQueueEntry.state === 'UNMERGEABLE' ? 'text-destructive' : 'text-status-warning'
      ),
      ...(ariaHidden !== undefined ? { 'aria-hidden': ariaHidden } : {})
    })
  }
  const providerIcon =
    variant === 'provider' && review.provider === 'gitlab' ? GitMerge : PullRequestIcon
  const Icon = getReviewStateIcon(review.state) ?? providerIcon
  return createElement(Icon, {
    className: cn(className, getReviewIconTone(review, { showChecks })),
    ...(ariaHidden !== undefined ? { 'aria-hidden': ariaHidden } : {})
  })
}
