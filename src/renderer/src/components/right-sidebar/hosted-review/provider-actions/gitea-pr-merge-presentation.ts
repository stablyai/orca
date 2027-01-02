import type { PRReviewDecision } from '#shared/github/pull-requests/pull-request-types'
import type {
  GiteaMergeMethod,
  GiteaPrDetails,
  GiteaPrReviewSummary
} from '#shared/source-control/gitea/gitea-pr-types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  resolveGiteaPRMergeState,
  type GiteaPRMergeStateInput,
  type GiteaPRMergeStateKind
} from '#shared/source-control/gitea/gitea-pr-merge-state'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  getPullRequestMergeConfirmationTitle,
  getPullRequestMergeMethodLabel
} from '@/components/github/pull-request-confirmation-copy'

export type GiteaPRMergePresentation = {
  label: string
  tooltip: string
  directMergeAvailable: boolean
}

export type GiteaReviewState = Pick<HostedReviewInfo, 'state' | 'status' | 'mergeable'>

/** Exactly what the chip reads from a server details payload. */
export type GiteaMergeDetails = Pick<GiteaPrDetails, 'state' | 'status' | 'mergeable' | 'review'>

/** The server's read is the only merge answer; the branch summary just names the state while it loads. */
function giteaMergeStateInput(
  details: GiteaMergeDetails | null,
  review: GiteaReviewState
): GiteaPRMergeStateInput {
  return {
    state: details?.state ?? review.state,
    status: details?.status ?? review.status,
    // Why: a branch summary that says mergeable cannot prove the server's current merge settings.
    mergeable: details?.mergeable ?? 'UNKNOWN',
    reviewDecision: details ? giteaReviewDecision(details.review.decision) : null
  }
}

function giteaReviewDecision(decision: GiteaPrReviewSummary['decision']): PRReviewDecision | null {
  switch (decision) {
    case 'approved':
      return 'APPROVED'
    case 'changes_requested':
      return 'CHANGES_REQUESTED'
    case 'review_required':
      return 'REVIEW_REQUIRED'
    case null:
      return null
  }
}

// Why: the chip labels stay provider-neutral so one wording already covers every host that offers a merge.
function presentGiteaMergeStateCopy(
  kind: GiteaPRMergeStateKind,
  t: Translate
): { label: string; tooltip: string } {
  switch (kind) {
    case 'merged':
      return {
        label: t('auto.components.github.pr.merge.state.83ecdbb4a6', 'Merged'),
        tooltip: t(
          'sourceControl.gitea.merge.state.mergedTooltip',
          'This pull request is already merged'
        )
      }
    case 'closed':
      return {
        label: t('auto.components.github.pr.merge.state.4f976d3450', 'Closed'),
        tooltip: t('sourceControl.gitea.merge.state.closedTooltip', 'This pull request is closed')
      }
    case 'draft':
      return {
        label: t('auto.components.github.pr.merge.state.ec8e2cebaa', 'Draft'),
        tooltip: t(
          'sourceControl.gitea.merge.state.draftTooltip',
          'This pull request is still a draft'
        )
      }
    case 'conflicts':
      return {
        label: t('auto.components.github.pr.merge.state.7e8bbe3cd7', 'Conflicts'),
        tooltip: t(
          'sourceControl.gitea.merge.state.conflictsTooltip',
          'Gitea reports merge conflicts'
        )
      }
    case 'changes_requested':
      return {
        label: t('auto.components.github.pr.merge.state.c606463dc2', 'Changes requested'),
        tooltip: t(
          'sourceControl.gitea.merge.state.changesRequestedTooltip',
          'A reviewer requested changes on this pull request'
        )
      }
    case 'review_required':
      return {
        label: t('auto.components.github.pr.merge.state.1f8eb81c0e', 'Approval required'),
        tooltip: t(
          'sourceControl.gitea.merge.state.approvalRequiredTooltip',
          'Gitea requires approval before this pull request can merge'
        )
      }
    case 'checking':
      return {
        label: t('auto.components.github.pr.merge.state.f958920f3a', 'Checking'),
        tooltip: t(
          'sourceControl.gitea.merge.state.checkingTooltip',
          'Gitea is still checking whether this pull request can merge'
        )
      }
    case 'mergeable_checks_failed':
      return {
        label: t('auto.components.github.pr.merge.state.87fa36ac83', 'Checks failed'),
        tooltip: t(
          'sourceControl.gitea.merge.state.checksFailedTooltip',
          'Gitea says this pull request can merge, but some checks failed'
        )
      }
    case 'mergeable_checks_pending':
      return {
        label: t('auto.components.github.pr.merge.state.4e2507176b', 'Checks pending'),
        tooltip: t(
          'sourceControl.gitea.merge.state.checksPendingTooltip',
          'Gitea says this pull request can merge, but checks are still running'
        )
      }
    case 'mergeable':
      return {
        label: t('auto.components.github.pr.merge.state.def355ff38', 'Able to merge'),
        tooltip: t(
          'sourceControl.gitea.merge.state.mergeableTooltip',
          'Gitea says this pull request can merge'
        )
      }
  }
}

/** Gitea's own mergeability, so the button mirrors what the server would answer right now. */
export function presentGiteaPRMergeState(
  details: GiteaMergeDetails | null,
  review: GiteaReviewState,
  t: Translate = translate
): GiteaPRMergePresentation {
  const decision = resolveGiteaPRMergeState(giteaMergeStateInput(details, review))
  return {
    ...presentGiteaMergeStateCopy(decision.kind, t),
    directMergeAvailable: decision.directMergeAvailable
  }
}

/** Gitea's own methods beyond the ones every host names the same way. */
export function giteaMergeMethodLabel(method: GiteaMergeMethod, t: Translate = translate): string {
  switch (method) {
    case 'rebase-merge':
      return t('sourceControl.gitea.merge.methods.rebaseMergeLabel', 'Rebase then merge commit')
    case 'fast-forward-only':
      return t('sourceControl.gitea.merge.methods.fastForwardOnlyLabel', 'Fast-forward only')
    case 'merge':
    case 'squash':
    case 'rebase':
      return getPullRequestMergeMethodLabel(method, t)
  }
}

export function giteaMergeConfirmationTitle(
  method: GiteaMergeMethod,
  number: number,
  t: Translate = translate
): string {
  switch (method) {
    case 'rebase-merge':
      return t(
        'sourceControl.gitea.merge.methods.rebaseMergeConfirmTitle',
        'Rebase PR #{{number}} then merge with a merge commit?',
        { number }
      )
    case 'fast-forward-only':
      return t(
        'sourceControl.gitea.merge.methods.fastForwardOnlyConfirmTitle',
        'Fast-forward PR #{{number}}?',
        { number }
      )
    case 'merge':
    case 'squash':
    case 'rebase':
      return getPullRequestMergeConfirmationTitle(method, number)
  }
}

export function giteaMergeConfirmationDescription(t: Translate = translate): string {
  return t(
    'sourceControl.gitea.merge.confirmDescription',
    'This will merge the pull request on Gitea.'
  )
}

export function giteaMergedToast(t: Translate = translate): string {
  return t('sourceControl.gitea.merge.mergedToast', 'Pull request merged')
}

export function giteaMergeAcceptedUnconfirmedToast(t: Translate = translate): string {
  return t(
    'sourceControl.gitea.merge.acceptedUnconfirmedToast',
    'Merge was accepted, but its result is not confirmed yet. Refresh to check the pull request.'
  )
}

export function giteaMergeNotConfirmedToast(t: Translate = translate): string {
  return t(
    'sourceControl.gitea.merge.notConfirmedToast',
    'Gitea did not confirm the merge. Refresh to check the pull request state.'
  )
}

export function giteaOpenMergeBoxLabel(t: Translate = translate): string {
  return t('sourceControl.gitea.merge.openMergeBox', 'Open merge box on Gitea')
}
