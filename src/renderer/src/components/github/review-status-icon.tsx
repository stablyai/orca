import type React from 'react'
import { createElement } from 'react'
import { GitMerge } from 'lucide-react'
import type { HostedReviewProvider } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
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
  const providerIcon =
    variant === 'provider' && review.provider === 'gitlab' ? GitMerge : PullRequestIcon
  const Icon =
    review.state === 'open' && review.inMergeQueue
      ? MergeQueueIcon
      : (getReviewStateIcon(review.state) ?? providerIcon)
  return createElement(Icon, {
    className: cn(className, getReviewIconTone(review, { showChecks })),
    ...(ariaHidden !== undefined ? { 'aria-hidden': ariaHidden } : {})
  })
}
