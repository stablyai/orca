import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon
} from 'lucide-react'
import type {
  HostedReviewProvider,
  HostedReviewState
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Translate } from '@/i18n/use-translate'
import type { ReviewIconReview } from '@/components/github/review-status-icon'
import {
  getReviewIconTone,
  getReviewStateIcon
} from '@/components/github/review-state-presentation'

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

export function getPullRequestStateWord(state: HostedReviewState, t: Translate): string {
  return state === 'draft'
    ? t('pullRequestSidebar.statusDraft', 'Draft')
    : state === 'open'
      ? t('pullRequestSidebar.readyForReview', 'Ready for review')
      : state === 'closed'
        ? t('pullRequestSidebar.statusClosed', 'Closed')
        : t('pullRequestSidebar.statusMerged', 'Merged')
}

/** The workspace card's glyph and tone, so a workspace's card and its Pull request tab read the same. */
export function resolvePullRequestTabIcon(review: ReviewIconReview | null | undefined): {
  icon: LucideIcon
  iconClassName?: string
  state?: HostedReviewState
} {
  if (!review) {
    return { icon: GitPullRequest }
  }
  return {
    icon:
      getReviewStateIcon(review.state) ??
      (review.provider === 'gitlab' ? GitMerge : GitPullRequest),
    iconClassName: getReviewIconTone(review),
    state: review.state
  }
}
