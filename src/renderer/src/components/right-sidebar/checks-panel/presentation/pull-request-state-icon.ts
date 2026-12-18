import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon
} from 'lucide-react'
import type { CheckPresentationOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type {
  HostedReviewProvider,
  HostedReviewState
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

export const STATE_INFO = {
  merged: [GitMerge, 'text-purple-600 dark:text-purple-400'],
  closed: [GitPullRequestClosed, 'text-destructive'],
  draft: [GitPullRequestDraft, 'text-muted-foreground'],
  open: [GitPullRequest, 'text-status-success']
} as const satisfies Record<HostedReviewState, readonly [LucideIcon, string]>

export function getPullRequestStateIcon(
  state: HostedReviewState,
  provider?: HostedReviewProvider
): readonly [LucideIcon, string] {
  const [BaseIcon, tone] = STATE_INFO[state]
  return [state === 'open' && provider === 'gitlab' ? GitMerge : BaseIcon, tone]
}

export function resolvePullRequestTabIcon(
  review:
    | {
        state?: HostedReviewState | null
        provider?: HostedReviewProvider
        checksStatus?: CheckPresentationOutcome | null
      }
    | null
    | undefined
): { icon: LucideIcon; iconClassName?: string; statusIndicator: 'pending' | 'failure' | null } {
  if (!review?.state) {
    return { icon: GitPullRequest, statusIndicator: null }
  }
  const [icon, iconClassName] = getPullRequestStateIcon(review.state, review.provider)
  const showsDot = review.state === 'open' || review.state === 'draft'
  const statusIndicator =
    showsDot && (review.checksStatus === 'pending' || review.checksStatus === 'failure')
      ? review.checksStatus
      : null
  return { icon, iconClassName, statusIndicator }
}
