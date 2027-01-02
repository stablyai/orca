import React from 'react'
import { Loader2, RefreshCw, Settings2 } from 'lucide-react'
import type { GitBranchCompareSummary } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitBranchLineTotal } from '../../../../../../shared/git/status/git-status-types'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { detachedHeadLabel } from '@/components/source-control/detached-head-labels'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Collapse } from '@/components/ui/collapse'
import { compareNeedsOtherBase, compareUnavailableMessage } from '../sync/compare-summary'
import { HeadIdentity } from './head-identity'
import type { WorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { SourceControlHeaderIconButton } from './header-icon-button'
import { SourceControlBranchLineTotalChip } from './branch-line-total-chip'
import {
  buildSourceControlCompareBaseStats,
  formatSourceControlRefLabel,
  resolveSourceControlDisplayedBaseRef,
  type SourceControlBranchContextStat
} from './branch-context-stats'

function ContextStat({ stat }: { stat: SourceControlBranchContextStat }): React.JSX.Element {
  // Make stats focusable so screen readers announce their base and keyboard users can open the tooltip.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="shrink-0 rounded-sm tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-ring"
          tabIndex={0}
          aria-label={stat.title}
          data-testid={`source-control-${stat.key}`}
        >
          {stat.label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {stat.title}
      </TooltipContent>
    </Tooltip>
  )
}

function resolveHeadFlowLabel(
  t: Translate,
  display: WorktreeGitIdentityDisplay | null | undefined
): string | null {
  if (display?.kind === 'branch') {
    return display.branchName
  }
  if (display?.kind === 'detached') {
    return detachedHeadLabel(t, display.shortHead)
  }
  return null
}

/**
 * Two rows: HEAD with the review action, then a quiet status line (commits vs base, line totals).
 * The base ref name is not shown; Change Base Ref lives in the overflow and scope menus, and the
 * group's accessible name still says which base the counts measure.
 */
export function SourceControlBranchContextRow({
  summary,
  compareBaseRef,
  headDisplay = null,
  headControl,
  branchLineTotal,
  reviewControl,
  operationRow = null,
  compareFailureShownBelow = false,
  onChangeBaseRef,
  onRetry
}: {
  summary: GitBranchCompareSummary | null
  compareBaseRef: string | null
  headDisplay?: WorktreeGitIdentityDisplay | null
  headControl?: React.ReactNode
  branchLineTotal?: GitBranchLineTotal | null
  reviewControl?: React.ReactNode
  /** A paused rebase, merge, cherry-pick or revert; it replaces the HEAD row and status line. */
  operationRow?: React.ReactNode
  /** The file list explains the failed compare, so the header doesn't repeat it. */
  compareFailureShownBelow?: boolean
  onChangeBaseRef?: () => void
  onRetry: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const displayedBaseRef = resolveSourceControlDisplayedBaseRef(summary, compareBaseRef)
  const baseLabel = displayedBaseRef ? formatSourceControlRefLabel(displayedBaseRef) : null
  const headLabel = resolveHeadFlowLabel(t, headDisplay)
  const flowLabel =
    headLabel != null && baseLabel != null
      ? t('auto.components.right.sidebar.SourceControl.b8c2e1a904', '{{value0}} → {{value1}}', {
          value0: headLabel,
          value1: baseLabel
        })
      : undefined
  const statusLine = resolveCompareStatusLine({
    summary,
    displayedBaseRef,
    baseLabel,
    compareFailureShownBelow,
    branchLineTotal,
    onChangeBaseRef,
    onRetry,
    t
  })

  // A paused operation owns the header: its row says what HEAD is doing, so the HEAD pill,
  // review action and compare stats wait until it ends.
  if (operationRow) {
    return (
      <div
        className="flex min-w-0 flex-col text-[11px] text-muted-foreground"
        data-testid="source-control-branch-context"
      >
        {operationRow}
      </div>
    )
  }
  const headRowShown = headDisplay != null || reviewControl != null
  if (!headRowShown && !statusLine) {
    return null
  }
  return (
    <div
      className="flex min-w-0 flex-col text-[11px] text-muted-foreground"
      role={flowLabel != null ? 'group' : undefined}
      aria-label={flowLabel}
      data-testid="source-control-branch-context"
    >
      {headRowShown ? (
        // gap-2 keeps the ellipsized branch name from reading as part of the review action.
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          <span className="flex min-w-0 flex-1 items-center">
            {headDisplay ? (headControl ?? <HeadIdentity display={headDisplay} />) : null}
          </span>
          {reviewControl}
        </div>
      ) : null}
      <Collapse open={Boolean(statusLine)}>
        {/* Keep 20px during the close animation so clean branches slide closed instead of snapping. */}
        {statusLine ?? <div className="h-5" aria-hidden="true" />}
      </Collapse>
    </div>
  )
}

function resolveCompareStatusLine({
  summary,
  displayedBaseRef,
  baseLabel,
  compareFailureShownBelow,
  branchLineTotal,
  onChangeBaseRef,
  onRetry,
  t
}: {
  summary: GitBranchCompareSummary | null
  displayedBaseRef: string | null
  baseLabel: string | null
  compareFailureShownBelow: boolean
  branchLineTotal: GitBranchLineTotal | null | undefined
  onChangeBaseRef?: () => void
  onRetry: () => void
  t: ReturnType<typeof useTranslate>
}): React.JSX.Element | null {
  if (baseLabel == null) {
    return null
  }
  if (!summary || summary.status === 'loading') {
    // aria-busy stays on the compare row, never on the whole header.
    return (
      <div className="flex h-5 min-w-0 items-center" aria-busy="true">
        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
        <span className="sr-only">
          {t(
            'auto.components.right.sidebar.SourceControl.compareLoadingAgainst',
            'Comparing against {{base}}',
            { base: baseLabel }
          )}
        </span>
      </div>
    )
  }
  if (summary.status !== 'ready') {
    if (compareFailureShownBelow) {
      return null
    }
    const failureMessage = compareUnavailableMessage(summary, t)
    const failureTitle =
      summary.status === 'error'
        ? (summary.errorMessage ?? failureMessage ?? undefined)
        : (failureMessage ?? undefined)
    const offerChangeBaseRef = compareNeedsOtherBase(summary) && onChangeBaseRef != null
    return (
      <div className="flex min-h-5 min-w-0 items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate" title={failureTitle}>
          {failureMessage}
        </span>
        {offerChangeBaseRef ? (
          <SourceControlHeaderIconButton
            icon={Settings2}
            label={t('auto.components.right.sidebar.SourceControl.476b77745b', 'Change Base Ref')}
            onClick={onChangeBaseRef}
          />
        ) : (
          <SourceControlHeaderIconButton
            icon={RefreshCw}
            label={t('auto.components.right.sidebar.SourceControl.286dbda4d6', 'Retry')}
            onClick={onRetry}
          />
        )}
      </div>
    )
  }
  const readyStats = buildSourceControlCompareBaseStats(summary, displayedBaseRef ?? '', t)
  const hasLineTotal = (branchLineTotal?.added ?? 0) > 0 || (branchLineTotal?.removed ?? 0) > 0
  // Up to date with nothing changed: hide the line rather than say so.
  if (readyStats.length === 0 && !hasLineTotal) {
    return null
  }
  return <ReadyStatusLine stats={readyStats} branchLineTotal={branchLineTotal} />
}

function ReadyStatusLine({
  stats,
  branchLineTotal
}: {
  stats: SourceControlBranchContextStat[]
  branchLineTotal: GitBranchLineTotal | null | undefined
}): React.JSX.Element {
  return (
    <div
      className="flex h-5 min-w-0 items-center gap-1.5"
      data-testid="source-control-branch-status-line"
    >
      {stats.map((stat) => (
        <ContextStat key={stat.key} stat={stat} />
      ))}
      <span className="min-w-0 flex-1" aria-hidden="true" />
      <SourceControlBranchLineTotalChip branchLineTotal={branchLineTotal} />
    </div>
  )
}
