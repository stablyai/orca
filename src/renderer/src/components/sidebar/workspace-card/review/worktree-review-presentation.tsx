import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import '../activity/worktree-card-empty-inputs'
import { checksLabel } from './workspace-review-check-label'
import { MergeQueueIcon, PullRequestIcon } from '../identity/worktree-card-glyphs'
import { presentReviewMergeQueueEntry } from '../../../github/review-merge-queue-presentation'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'

// Last-known review data; the marker lets offscreen rows drop it so reveal re-anchors its shared clock.
export const STALE_REVIEW_SHIMMER =
  'stale-review-shimmer shimmer shimmer-duration-2400 shimmer-steps-30'

export function getReviewLabel(review: WorktreeCardPrDisplay): 'MR' | 'PR' {
  return review.provider === 'gitlab' ? 'MR' : 'PR'
}

export function getReviewStatusLabel(
  review: WorktreeCardPrDisplay,
  t: Translate = translate
): string {
  const values = { review: getReviewLabel(review) }
  if (review.state === 'merged') {
    return t('workspace.reviewStatus.merged', '{{review}}: Merged', values)
  }
  if (review.state === 'closed') {
    return t('workspace.reviewStatus.closed', '{{review}}: Closed', values)
  }
  if (review.state === 'draft') {
    return t('workspace.reviewStatus.draft', '{{review}}: Draft', values)
  }
  if (review.state === 'open' && review.mergeQueueEntry) {
    const { label, tooltip } = presentReviewMergeQueueEntry(review.mergeQueueEntry)
    return `${getReviewLabel(review)}: ${label} · ${tooltip}`
  }
  const outcome = review.status
    ? getProviderChecksOutcome(review.checksSummary, review.status)
    : undefined
  if (outcome === 'cancelled') {
    return `${getReviewLabel(review)}: ${checksLabel(outcome, t)}`
  }
  if (outcome === 'failure') {
    return t('workspace.reviewStatus.checksFailed', '{{review}} checks: Failed', values)
  }
  if (outcome === 'pending') {
    return t('workspace.reviewStatus.checksPending', '{{review}} checks: Pending', values)
  }
  if (outcome === 'success') {
    return t('workspace.reviewStatus.checksPassing', '{{review}} checks: Passing', values)
  }
  return t('workspace.reviewStatus.open', '{{review}}: Open', values)
}

export function getProviderName(review: WorktreeCardPrDisplay): string {
  if (review.provider === 'gitlab') {
    return 'GitLab'
  }
  if (review.provider === 'bitbucket') {
    return 'Bitbucket'
  }
  if (review.provider === 'azure-devops') {
    return 'Azure DevOps'
  }
  if (review.provider === 'gitea') {
    return 'Gitea'
  }
  return 'GitHub'
}

// Open reviews take check tones; draft/closed/merged keep state tones, and unconfirmed stateless rows flag problems only.
export function getReviewChecksTone(status: CheckPresentationOutcome | undefined): string | null {
  if (status === 'failure') {
    return 'text-rose-500/85'
  }
  if (status === 'pending') {
    return 'text-amber-500/85'
  }
  if (status === 'success') {
    return 'text-emerald-500/80'
  }
  return status === 'cancelled' ? 'text-muted-foreground/60' : null
}

function getCheckTone(
  review: Pick<WorktreeCardPrDisplay, 'state' | 'status' | 'checksSummary'>
): string | null {
  if ((review.state && review.state !== 'open') || (!review.state && review.status === 'success')) {
    return null
  }
  return getReviewChecksTone(
    review.status ? getProviderChecksOutcome(review.checksSummary, review.status) : undefined
  )
}

function getStateTone(state: WorktreeCardPrDisplay['state']): string {
  if (state === 'merged') {
    return 'text-purple-600/70 dark:text-purple-400/70'
  }
  if (state === 'open') {
    return 'text-emerald-500/80'
  }
  if (state === 'closed') {
    return 'text-muted-foreground/60'
  }
  if (state === 'draft') {
    return 'text-muted-foreground/50'
  }
  return 'text-muted-foreground opacity-70'
}

export function ReviewIcon({
  review,
  className,
  variant = 'provider',
  showChecks = true
}: {
  review: Pick<WorktreeCardPrDisplay, 'state' | 'status' | 'checksSummary' | 'mergeQueueEntry'> &
    Partial<Pick<WorktreeCardPrDisplay, 'provider'>>
  className?: string
  variant?: 'provider' | 'generic'
  showChecks?: boolean
}): React.JSX.Element {
  if (review.state === 'open' && review.mergeQueueEntry) {
    return createElement(MergeQueueIcon, {
      className: cn(
        className,
        review.mergeQueueEntry.state === 'UNMERGEABLE' ? 'text-destructive' : 'text-status-warning'
      )
    })
  }
  const providerIcon =
    variant === 'provider' && review.provider === 'gitlab' ? GitMerge : PullRequestIcon
  const Icon = getReviewStateIcon(review.state) ?? providerIcon
  return createElement(Icon, {
    className: cn(
      className,
      (showChecks ? getCheckTone(review) : null) ?? getStateTone(review.state)
    )
  })
}
