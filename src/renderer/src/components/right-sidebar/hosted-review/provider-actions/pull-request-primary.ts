import type { Translate } from '@/i18n/use-translate'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { getPullRequestMergeMethodLabel } from '@/components/github/pull-request-confirmation-copy'
import type {
  GitHubPRMergeMethod,
  PRConflictSummary
} from '#shared/github/pull-requests/pull-request-types'
import { isDetailedChecksPanelReviewProvider } from '../../checks-panel/review-state/checks-panel-review'
import type { HostedReviewActionModel } from './HostedReviewActions'
import {
  pullRequestStatusMenuItems,
  type PullRequestStatusAccess,
  type PullRequestStatusMenuItem
} from './pull-request-status-change'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'

const MAX_TOOLTIP_FILES = 8
type PullRequestMenuSection = { id: string; rows: PullRequestMenuRow[] }

function joinMenuSections(...sections: PullRequestMenuSection[]): PullRequestMenuRow[] {
  return sections
    .filter((section) => section.rows.length > 0)
    .flatMap((section, index) =>
      index > 0
        ? [{ kind: 'separator', id: `separator-${section.id}` }, ...section.rows]
        : section.rows
    )
}

export type PullRequestAction =
  | { kind: 'merge'; method: GitHubPRMergeMethod }
  | { kind: 'auto-merge' }
  | { kind: 'status'; item: PullRequestStatusMenuItem }
  | {
      kind: 'delete-workspace' | 'resolve-conflicts' | 'fix-checks' | 'resolve-comments' | 'queued'
    }

export type PullRequestMenuRow =
  | { action: PullRequestAction; label: string; disabled: boolean }
  | { kind: 'separator'; id: string }

export type PullRequestPrimary = {
  action: PullRequestAction
  label: string
  variant: 'merge' | 'default' | 'outline' | 'destructive-chip'
  disabled: boolean
  /** Lines: why it is disabled, or what an enabled action will do. */
  tooltip: string[]
  /** Null means no arrow; an empty list keeps a disabled arrow in place until access is read. */
  menu: PullRequestMenuRow[] | null
}

export type PullRequestAgentAction = {
  busy: boolean
  disabledReason?: string
  run: () => void
}

export type PullRequestMergeOptions = Pick<
  HostedReviewActionModel,
  'mergePresentation' | 'mergeMethods' | 'stackUsesMergeQueue'
> & { isStack: boolean; viewerDenied: boolean }

/** Agent actions are null when there is nothing to fix or AI actions are turned off. */
export type PullRequestBlockers = {
  merge: PullRequestMergeOptions
  conflicts: PullRequestAgentAction | null
  conflictSummary?: PRConflictSummary
  failingChecks: PullRequestAgentAction | null
  openThreads: PullRequestAgentAction | null
  /** False when the shown review belongs to a branch this workspace doesn't have checked out. */
  checkedOut: boolean
  canDeleteWorkspace: boolean
  hasOtherOpenReview: boolean
}

function conflictTooltip(summary: PRConflictSummary | undefined, t: Translate): string[] {
  if (summary?.localMergeState === 'clean') {
    return [
      t(
        'auto.components.right.sidebar.checks.panel.content.f5bc5c4cf1',
        'The hosting provider reports conflicts, but local Git did not reproduce them. Refresh the review or push the branch to recalculate mergeability.'
      )
    ]
  }
  if (!summary?.files.length) {
    return []
  }
  const hidden = summary.files.length - MAX_TOOLTIP_FILES
  return [
    ...summary.files.slice(0, MAX_TOOLTIP_FILES),
    ...(hidden > 0
      ? [t('pullRequestSidebar.moreConflictingFiles', '+{{count}} more', { count: hidden })]
      : []),
    ...(summary.commitsBehind > 0
      ? [
          t(
            'auto.components.right.sidebar.checks.panel.content.commitsBehind',
            '{{count}} commits behind',
            { count: summary.commitsBehind, defaultValue_one: '{{count}} commit behind' }
          )
        ]
      : [])
  ]
}

function isInMergeQueue(review: HostedReviewActionInfo): boolean {
  return (
    review.provider === 'github' &&
    review.mergeQueueRequired === true &&
    review.autoMergeEnabled === true &&
    !['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(review.reviewDecision ?? '') &&
    !['DIRTY', 'BEHIND', 'BLOCKED'].includes(review.mergeStateStatus ?? '')
  )
}

/** The one main action a review offers, and the rows behind its arrow. Null when it offers none. */
export function resolvePullRequestPrimary(
  review: HostedReviewActionInfo,
  access: PullRequestStatusAccess | null,
  blockers: PullRequestBlockers,
  t: Translate
): PullRequestPrimary | null {
  if (review.state === 'merged') {
    return blockers.canDeleteWorkspace && !blockers.hasOtherOpenReview
      ? {
          action: { kind: 'delete-workspace' },
          label: t(
            'auto.components.right.sidebar.HostedReviewActions.e4aca40024',
            'Delete Workspace'
          ),
          variant: 'destructive-chip',
          disabled: false,
          tooltip: [],
          menu: null
        }
      : null
  }
  if (!isDetailedChecksPanelReviewProvider(review.provider)) {
    return null
  }

  const { shortLabel, reviewLabel } = localizedHostedReviewCopy(
    review.provider === 'gitlab' ? 'gitlab' : 'github',
    t
  )
  const allowed = pullRequestStatusMenuItems(review.state, access)
  const statusLabels: Record<PullRequestStatusMenuItem, string> = {
    draft: t('pullRequestSidebar.convertToDraft', 'Convert to draft'),
    ready: t('pullRequestSidebar.readyForReview', 'Ready for review'),
    close: t('auto.components.right.sidebar.HostedReviewActions.closeReview', 'Close {{review}}', {
      review: shortLabel
    }),
    reopen: t('auto.components.right.sidebar.HostedReviewActions.3ce211ece6', 'Reopen {{value0}}', {
      value0: shortLabel
    })
  }
  const statusPrimary = (
    item: 'ready' | 'reopen',
    menu: PullRequestPrimary['menu'],
    hint: string[] = []
  ): PullRequestPrimary => {
    // Only a known refusal blocks; until access is read, the host answers the write itself.
    const denied = access !== null && !allowed.includes(item)
    return {
      action: { kind: 'status', item },
      label: statusLabels[item],
      variant: 'default',
      disabled: denied,
      tooltip: denied
        ? [
            t(
              'pullRequestSidebar.writePermissionDenied',
              "You don't have permission to change this {{review}}.",
              { review: reviewLabel }
            ),
            ...hint
          ]
        : hint,
      menu
    }
  }
  if (review.state === 'closed') {
    return statusPrimary('reopen', null)
  }

  const isDraft = review.state === 'draft'
  const statusRows = (items: PullRequestStatusMenuItem[]): PullRequestMenuRow[] =>
    items
      .filter((item) => allowed.includes(item))
      .map((item) => ({
        action: { kind: 'status', item },
        label: statusLabels[item],
        disabled: false
      }))
  const arrow = (rows: PullRequestMenuRow[]): PullRequestPrimary['menu'] =>
    rows.length > 0 || access === null ? rows : null
  const stateRows = statusRows([isDraft ? 'ready' : 'draft', 'close'])

  const { merge } = blockers
  const { directMergeAvailable, autoMergeAction, tooltip: mergeReason } = merge.mergePresentation
  const methodRows: PullRequestMenuRow[] =
    isDraft || merge.viewerDenied || merge.stackUsesMergeQueue
      ? []
      : merge.mergeMethods.methods.map((method) => ({
          action: { kind: 'merge' as const, method },
          label: getPullRequestMergeMethodLabel(method, t),
          disabled: !directMergeAvailable
        }))
  const autoMergeRow: PullRequestMenuRow[] =
    !isDraft && autoMergeAction && (!merge.viewerDenied || autoMergeAction.kind === 'disable')
      ? [
          {
            action: { kind: 'auto-merge' as const },
            label: autoMergeAction.label,
            disabled: false
          }
        ]
      : []
  const disableAutoMergeRow = autoMergeAction?.kind === 'disable' ? autoMergeRow : []
  const mergeMenu = arrow(
    joinMenuSections(
      { id: 'methods', rows: methodRows },
      { id: 'auto-merge', rows: autoMergeRow },
      { id: 'status', rows: stateRows }
    )
  )

  const agentPrimary = (
    kind: 'resolve-conflicts' | 'fix-checks' | 'resolve-comments',
    label: string,
    agent: PullRequestAgentAction,
    menu: PullRequestPrimary['menu'],
    hint: string[] = []
  ): PullRequestPrimary => {
    const reason = blockers.checkedOut
      ? agent.disabledReason
      : t('pullRequestSidebar.branchNotCheckedOut', "This branch isn't checked out here.")
    return {
      action: { kind },
      label,
      variant: 'default',
      disabled: Boolean(reason),
      tooltip: reason ? [reason, ...hint] : hint,
      menu
    }
  }
  const isConflicting = review.mergeable === 'CONFLICTING' || review.mergeStateStatus === 'DIRTY'
  const conflictLines = isConflicting ? conflictTooltip(blockers.conflictSummary, t) : []
  if (review.mergeable === 'CONFLICTING' && blockers.conflicts) {
    return agentPrimary(
      'resolve-conflicts',
      t('pullRequestSidebar.resolveConflicts', 'Resolve conflicts'),
      blockers.conflicts,
      arrow(
        joinMenuSections(
          { id: 'auto-merge', rows: disableAutoMergeRow },
          { id: 'status', rows: stateRows }
        )
      ),
      conflictLines
    )
  }
  if (blockers.failingChecks) {
    return agentPrimary(
      'fix-checks',
      t('pullRequestSidebar.fixChecks', 'Fix checks'),
      blockers.failingChecks,
      mergeMenu,
      conflictLines
    )
  }
  if (isDraft) {
    return statusPrimary('ready', arrow(statusRows(['close'])), conflictLines)
  }
  if (review.reviewDecision === 'CHANGES_REQUESTED' && blockers.openThreads) {
    return agentPrimary(
      'resolve-comments',
      t('pullRequestSidebar.resolveComments', 'Resolve comments'),
      blockers.openThreads,
      mergeMenu,
      conflictLines
    )
  }
  if (isInMergeQueue(review) && !directMergeAvailable) {
    const canLeave = autoMergeAction?.kind === 'disable'
    return {
      action: { kind: canLeave ? 'auto-merge' : 'queued' },
      label: canLeave
        ? t('pullRequestSidebar.leaveQueue', 'Leave queue')
        : t('pullRequestSidebar.queued', 'Queued'),
      variant: 'outline',
      disabled: !canLeave,
      tooltip: [t('pullRequestSidebar.inMergeQueue', 'In merge queue'), ...conflictLines],
      menu: arrow(stateRows)
    }
  }
  if (!directMergeAvailable && autoMergeAction) {
    return {
      action: { kind: 'auto-merge' },
      label: autoMergeAction.label,
      variant: 'merge',
      disabled: false,
      tooltip: [autoMergeAction.tooltip, ...conflictLines].filter(Boolean),
      menu: mergeMenu
    }
  }
  return {
    action: { kind: 'merge', method: merge.mergeMethods.defaultMethod },
    label: t('auto.components.github.pr.merge.state.bd4f27b50e', 'Merge'),
    variant: 'merge',
    disabled: !directMergeAvailable,
    tooltip:
      !directMergeAvailable || merge.isStack
        ? [mergeReason, ...conflictLines].filter(Boolean)
        : conflictLines,
    menu: mergeMenu
  }
}
