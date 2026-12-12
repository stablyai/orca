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
  className = 'size-3.5',
  'aria-label': ariaLabel
}: {
  state: HostedReviewState
  provider: HostedReviewProvider
  className?: string
  'aria-label'?: string
}): React.JSX.Element {
  const iconClass = cn('shrink-0', getReviewStateTone(state), 'border-0 bg-transparent', className)
  const a11yProps = ariaLabel ? { role: 'img' as const, 'aria-label': ariaLabel } : {}
  if (state === 'merged') {
    return <GitMerge className={iconClass} {...a11yProps} />
  }
  if (state === 'closed') {
    return <GitPullRequestClosed className={iconClass} {...a11yProps} />
  }
  if (state === 'draft') {
    return <GitPullRequestDraft className={iconClass} {...a11yProps} />
  }
  return provider === 'gitlab' ? (
    <GitMerge className={iconClass} {...a11yProps} />
  ) : (
    <GitPullRequest className={iconClass} {...a11yProps} />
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
