import type {
  ConfirmationDialogContextValue,
  ConfirmationDialogOptions
} from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { gitRefTargetsBranchName } from '#shared/git/remotes/git-remote-branch-name'
import type { GitUpstreamStatus } from '#shared/git/status/git-status-types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'

/** Local commits the review lacks; 0 unless `ahead` was counted against the review's own branch. */
export function countCommitsMissingFromReview(
  review: Pick<HostedReviewInfo, 'headRefName' | 'headSha'>,
  upstream: GitUpstreamStatus | undefined,
  localHead: string | null
): number {
  if (
    !upstream?.hasUpstream ||
    !review.headRefName ||
    !review.headSha ||
    !localHead ||
    localHead === review.headSha ||
    // Git prints remotes/origin/x when a local branch is itself named origin/x.
    !gitRefTargetsBranchName(upstream.upstreamName?.replace(/^remotes\//, ''), review.headRefName)
  ) {
    return 0
  }
  return upstream.ahead
}

/** Asks before a merge that leaves commits behind or lands a stack; resolves true to go on. */
export async function confirmMerge(
  confirm: ConfirmationDialogContextValue,
  {
    unpushedCount: count,
    reviewRef,
    confirmLabel,
    stackConfirmation
  }: {
    unpushedCount: number
    reviewRef: string
    confirmLabel?: string
    stackConfirmation?: ConfirmationDialogOptions | null
  }
): Promise<boolean> {
  if (count === 0) {
    return stackConfirmation ? confirm(stackConfirmation) : true
  }
  if (stackConfirmation) {
    return confirm({
      ...stackConfirmation,
      description: translate(
        'auto.components.right.sidebar.HostedReviewActions.unpushedStackDescription',
        '{{description}} {{count}} unpushed commits will not be merged.',
        {
          count,
          description: stackConfirmation.description,
          defaultValue_one: '{{description}} {{count}} unpushed commit will not be merged.'
        }
      )
    })
  }
  return confirm({
    title: translate(
      'auto.components.right.sidebar.HostedReviewActions.unpushedMergeTitle',
      'Merge without {{count}} unpushed commits?',
      { count, defaultValue_one: 'Merge without {{count}} unpushed commit?' }
    ),
    description: translate(
      'auto.components.right.sidebar.HostedReviewActions.unpushedMergeDescription',
      '{{review}} does not contain these commits. To merge them too, cancel and push first.',
      {
        count,
        review: reviewRef,
        defaultValue_one:
          '{{review}} does not contain this commit. To merge it too, cancel and push first.'
      }
    ),
    confirmLabel:
      confirmLabel ??
      translate(
        'auto.components.right.sidebar.HostedReviewActions.unpushedMergeConfirm',
        'Merge anyway'
      )
  })
}
