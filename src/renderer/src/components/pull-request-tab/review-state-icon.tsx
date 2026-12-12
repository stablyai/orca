import React from 'react'
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react'
import { getReviewStateTone } from '@/components/github/review-state-presentation'
import { cn } from '@/lib/class-names'
import type { Translate } from '@/i18n/use-translate'
import type {
  HostedReviewProvider,
  HostedReviewState
} from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PRReviewDecision } from '../../../../shared/github/pull-requests/pull-request-types'

export function ReviewStateIcon({
  state,
  provider,
  className = 'size-3.5'
}: {
  state: HostedReviewState
  provider: HostedReviewProvider
  className?: string
}): React.JSX.Element {
  const iconClass = cn('shrink-0', getReviewStateTone(state), 'border-0 bg-transparent', className)
  if (state === 'merged') {
    return <GitMerge className={iconClass} />
  }
  if (state === 'closed') {
    return <GitPullRequestClosed className={iconClass} />
  }
  if (state === 'draft') {
    return <GitPullRequestDraft className={iconClass} />
  }
  return provider === 'gitlab' ? (
    <GitMerge className={iconClass} />
  ) : (
    <GitPullRequest className={iconClass} />
  )
}

export function getHostedReviewStateLabel(state: HostedReviewState, t: Translate): string {
  if (state === 'merged') {
    return t('pullRequestTab.state.merged', 'Merged')
  }
  if (state === 'closed') {
    return t('pullRequestTab.state.closed', 'Closed')
  }
  if (state === 'draft') {
    return t('pullRequestTab.state.draft', 'Draft')
  }
  return t('pullRequestTab.state.open', 'Open')
}

export function getReviewDecisionLabel(
  decision: PRReviewDecision | null | undefined,
  t: Translate
): string | null {
  if (decision === 'APPROVED') {
    return t('pullRequestTab.decision.approved', 'Approved')
  }
  if (decision === 'CHANGES_REQUESTED') {
    return t('pullRequestTab.decision.changesRequested', 'Changes requested')
  }
  if (decision === 'REVIEW_REQUIRED') {
    return t('pullRequestTab.decision.reviewRequired', 'Review required')
  }
  return null
}
