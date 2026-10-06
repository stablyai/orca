import {
  getGitHubPRMergeChip,
  resolveGitHubPRMergeState,
  type GitHubPRAutoMergeActionIntent,
  type GitHubPRMergeChipKind,
  type GitHubPRMergeStateInput,
  type HostedReviewMergeTone
} from '../../../../shared/github/pull-requests/merge/pull-request-merge-state'
import type { ReviewMergeQueueEntry } from '../../../../shared/github/pull-requests/merge/review-merge-queue-entry'
import { presentReviewMergeQueueEntry } from './review-merge-queue-presentation'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type GitHubPRAutoMergeAction = {
  kind: 'enable' | 'disable'
  label: string
  tooltip: string
}

export type GitHubPRMergeStatePresentation = {
  label: string
  tone: string
  tooltip: string
  directMergeAvailable: boolean
  autoMergeAction: GitHubPRAutoMergeAction | null
}

const MUTED_TONE = 'border-border/60 bg-background/70 text-muted-foreground'
const SUCCESS_TONE =
  'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
const WARNING_TONE = 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-200'
const DANGER_TONE = 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-200'
const TONE_CLASSES: Record<HostedReviewMergeTone, string> = {
  neutral: MUTED_TONE,
  success: SUCCESS_TONE,
  warning: WARNING_TONE,
  danger: DANGER_TONE
}

function presentAutoMergeAction(
  intent: GitHubPRAutoMergeActionIntent | null,
  t: Translate = translate
): GitHubPRAutoMergeAction | null {
  switch (intent) {
    case null:
      return null
    case 'disable_auto_merge':
      return {
        kind: 'disable',
        label: t('auto.components.github.pr.merge.state.48d75ae118', 'Disable auto-merge'),
        tooltip: t(
          'auto.components.github.pr.merge.state.62703b1dc4',
          'GitHub auto-merge is enabled for this pull request'
        )
      }
    case 'merge_when_ready':
      return {
        kind: 'enable',
        label: t('auto.components.github.pr.merge.state.b169f943e1', 'Merge when ready'),
        tooltip: t(
          'auto.components.github.pr.merge.state.331ebe1170',
          'Add this pull request to the GitHub merge queue'
        )
      }
    case 'enable_auto_merge':
      return {
        kind: 'enable',
        label: t('auto.components.github.pr.merge.state.4ab19a62ef', 'Enable auto-merge'),
        tooltip: t(
          'auto.components.github.pr.merge.state.8f6cb3772f',
          'Merge this pull request automatically once requirements are met'
        )
      }
  }
}

function presentMergeChipKind(
  kind: GitHubPRMergeChipKind,
  t: Translate = translate
): Pick<GitHubPRMergeStatePresentation, 'label' | 'tooltip'> {
  switch (kind) {
    case 'merged':
      return {
        label: t('auto.components.github.pr.merge.state.83ecdbb4a6', 'Merged'),
        tooltip: t(
          'auto.components.github.pr.merge.state.62eb8d39da',
          'This pull request is already merged'
        )
      }
    case 'closed':
      return {
        label: t('auto.components.github.pr.merge.state.4f976d3450', 'Closed'),
        tooltip: t(
          'auto.components.github.pr.merge.state.820fd21663',
          'This pull request is closed'
        )
      }
    case 'draft':
      return {
        label: t('auto.components.github.pr.merge.state.ec8e2cebaa', 'Draft'),
        tooltip: t(
          'auto.components.github.pr.merge.state.f03028e055',
          'This pull request is still a draft'
        )
      }
    case 'review_required':
      return {
        label: t('auto.components.github.pr.merge.state.1f8eb81c0e', 'Approval required'),
        tooltip: t(
          'auto.components.github.pr.merge.state.a20db875ed',
          'GitHub requires review approval before this pull request can merge'
        )
      }
    case 'changes_requested':
      return {
        label: t('auto.components.github.pr.merge.state.c606463dc2', 'Changes requested'),
        tooltip: t(
          'auto.components.github.pr.merge.state.b289646bcd',
          'GitHub reports requested changes on this pull request'
        )
      }
    case 'conflicts':
      return {
        label: t('auto.components.github.pr.merge.state.7e8bbe3cd7', 'Conflicts'),
        tooltip: t(
          'auto.components.github.pr.merge.state.b37d45bca9',
          'GitHub reports merge conflicts'
        )
      }
    case 'merge_queue':
    case 'merge_queue_auto_merge_on':
      return {
        label:
          kind === 'merge_queue_auto_merge_on'
            ? t('auto.components.github.pr.merge.state.autoMergeOn', 'Auto-merge on')
            : t('auto.components.github.pr.merge.state.b169f943e1', 'Merge when ready'),
        tooltip: t(
          'auto.components.github.pr.merge.state.35ec24bc43',
          'This base branch uses GitHub merge queue'
        )
      }
    case 'merge_status_unavailable':
      return {
        label: t('auto.components.github.pr.merge.state.bd4f27b50e', 'Merge'),
        tooltip: t(
          'auto.components.github.pr.merge.state.09896aad26',
          'Merge status is unavailable for this PR'
        )
      }
    case 'behind':
      return {
        label: t('auto.components.github.pr.merge.state.039c072f94', 'Behind'),
        tooltip: t(
          'auto.components.github.pr.merge.state.c614e2660a',
          'Update the branch before merging'
        )
      }
    case 'blocked':
      return {
        label: t('auto.components.github.pr.merge.state.bf5e4c6c92', 'Blocked'),
        tooltip: t(
          'auto.components.github.pr.merge.state.1766eb46ba',
          'GitHub reports this pull request is blocked'
        )
      }
    case 'checks_cancelled':
      return {
        label: t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled'),
        tooltip: t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
      }
    case 'mergeable_checks_failed':
      return {
        label: t('auto.components.github.pr.merge.state.87fa36ac83', 'Checks failed'),
        tooltip: t(
          'auto.components.github.pr.merge.state.1432ecff30',
          'GitHub says this PR can merge, but some checks failed'
        )
      }
    case 'mergeable_checks_pending':
      return {
        label: t('auto.components.github.pr.merge.state.4e2507176b', 'Checks pending'),
        tooltip: t(
          'auto.components.github.pr.merge.state.9bd983ce8f',
          'GitHub says this PR can merge, but checks are still running'
        )
      }
    case 'mergeable_checks_passed':
      return {
        label: t('auto.components.github.pr.merge.state.def355ff38', 'Able to merge'),
        tooltip: t(
          'auto.components.github.pr.merge.state.e42c5bae67',
          'GitHub says this PR can merge and checks passed'
        )
      }
    case 'mergeable':
      return {
        label: t('auto.components.github.pr.merge.state.def355ff38', 'Able to merge'),
        tooltip: t(
          'auto.components.github.pr.merge.state.cbf0113af6',
          'GitHub says this PR can merge'
        )
      }
    case 'checks_passed':
      return {
        label: t('auto.components.github.pr.merge.state.a5b66afb58', 'Checks passed'),
        tooltip: t(
          'auto.components.github.pr.merge.state.fbd4f57f0a',
          'Checks passed. Merge eligibility will be checked again before merging.'
        )
      }
    case 'checking':
      return {
        label: t('auto.components.github.pr.merge.state.f958920f3a', 'Checking'),
        tooltip: t(
          'auto.components.github.pr.merge.state.a80132573b',
          'GitHub is still computing this pull request merge status'
        )
      }
  }
}

export function viewerMergeDeniedTooltip(t: Translate = translate): string {
  return t(
    'auto.components.github.pr.merge.state.viewerMergeDenied',
    "Your GitHub account can't merge into this repository"
  )
}

export function presentGitHubPRMergeState(
  item: GitHubPRMergeStateInput & { mergeQueueEntry?: ReviewMergeQueueEntry | null },
  t?: Translate
): GitHubPRMergeStatePresentation {
  // A queued PR is past the review and check gates, and GitHub owns the merge, so offer no merge action.
  if (item.state === 'open' && item.mergeQueueEntry) {
    const { label, tooltip, blocked } = presentReviewMergeQueueEntry(item.mergeQueueEntry, t)
    return {
      label,
      tone: blocked ? DANGER_TONE : WARNING_TONE,
      tooltip,
      directMergeAvailable: false,
      autoMergeAction: null
    }
  }
  const decision = resolveGitHubPRMergeState(item)
  const chip = getGitHubPRMergeChip(decision.kind, item)
  const chipCopy = presentMergeChipKind(chip.kind, t)
  return {
    label: chipCopy.label,
    // The label keeps the PR's state; the tooltip names what blocks the merge action.
    tooltip: decision.viewerMergeDenied ? viewerMergeDeniedTooltip(t) : chipCopy.tooltip,
    tone: TONE_CLASSES[chip.tone],
    directMergeAvailable: decision.directMergeAvailable,
    autoMergeAction: presentAutoMergeAction(decision.autoMergeAction, t)
  }
}
