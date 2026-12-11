import React from 'react'
import { ChevronDown, Eye, EyeOff, ExternalLink, Trash2, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupReviewInfo } from '../candidate-evidence/workspace-cleanup-review-lookup'
import { getWorkspaceCleanupReviewStateLabel } from '../browse/workspace-cleanup-facet-labels'
import { getWorkspaceCleanupCandidateAccessibleName } from './workspace-cleanup-host-label'
import { getReviewTooltip } from './workspace-cleanup-review-labels'

type CandidateRowTrailingProps = {
  candidate: WorkspaceCleanupCandidate
  identity: string
  expanded: boolean
  hasExpandableDetails: boolean
  /** Queueable and not already deleting; gates Remove. */
  selectable: boolean
  reviewInfo: WorkspaceCleanupReviewInfo
  lastActivityLabel: string
  lastActiveDetail: string
  sizeLabel: string | null
  showSizeColumn: boolean
  onIgnore: (candidate: WorkspaceCleanupCandidate) => void
  onRestore: (candidate: WorkspaceCleanupCandidate) => void
  onRemove: (candidate: WorkspaceCleanupCandidate) => void
  onToggleExpanded: (identity: string) => void
  onView: (candidate: WorkspaceCleanupCandidate) => void
}

/** Hover actions, review pill, fixed activity/size columns, then chevron so numbers stay aligned. */
export function CandidateRowTrailing({
  candidate,
  identity,
  expanded,
  hasExpandableDetails,
  selectable,
  reviewInfo,
  lastActivityLabel,
  lastActiveDetail,
  sizeLabel,
  showSizeColumn,
  onIgnore,
  onRestore,
  onRemove,
  onToggleExpanded,
  onView
}: CandidateRowTrailingProps): React.JSX.Element {
  const t = useTranslate()
  const accessibleName = getWorkspaceCleanupCandidateAccessibleName(candidate, t)
  const expandLabel = expanded
    ? t('auto.components.workspace.cleanup.candidateRow.collapseDetails', 'Collapse details')
    : t('auto.components.workspace.cleanup.candidateRow.expandDetails', 'Expand details')
  const activityUnknown = candidate.lastActivityAt === 0

  return (
    <div className="flex h-6 shrink-0 items-center gap-2.5">
      {/* Secondary actions surface on row hover or keyboard focus; touch screens always show them. */}
      <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 [[class~='group/row']:has(:focus-visible)_&]:opacity-100 [@media(hover:none)]:opacity-100">
        <RowIconAction
          icon={ExternalLink}
          tooltip={t('components.workspace.cleanup.browse.openWorkspace', 'Open workspace')}
          ariaLabel={t(
            'components.workspace.cleanup.browse.openWorkspaceNamed',
            'Open {{value0}}',
            { value0: accessibleName }
          )}
          onClick={() => onView(candidate)}
        />
        {candidate.blockers.includes('dismissed') ? (
          <RowIconAction
            icon={Eye}
            tooltip={t('components.workspace.cleanup.browse.stopIgnoring', 'Stop ignoring')}
            ariaLabel={t(
              'components.workspace.cleanup.browse.stopIgnoringNamed',
              'Stop ignoring {{value0}}',
              { value0: accessibleName }
            )}
            onClick={() => onRestore(candidate)}
          />
        ) : (
          <RowIconAction
            icon={EyeOff}
            tooltip={t(
              'components.workspace.cleanup.browse.ignoreTooltip',
              'Ignore: skip in bulk delete'
            )}
            ariaLabel={t(
              'auto.components.workspace.cleanup.WorkspaceCleanupDialog.a9957007eb',
              'Ignore {{value0}}',
              { value0: accessibleName }
            )}
            onClick={() => onIgnore(candidate)}
          />
        )}
        {selectable ? (
          <RowIconAction
            icon={Trash2}
            tooltip={t(
              'auto.components.workspace.cleanup.WorkspaceCleanupDialog.9cc26c019d',
              'Remove'
            )}
            ariaLabel={t(
              'auto.components.workspace.cleanup.WorkspaceCleanupDialog.3828408538',
              'Remove {{value0}}',
              { value0: accessibleName }
            )}
            className="text-destructive hover:text-destructive"
            removeTarget={identity}
            onClick={() => onRemove(candidate)}
          />
        ) : (
          <ActionSlotPlaceholder />
        )}
      </div>

      {reviewInfo.label ? <ReviewPill reviewInfo={reviewInfo} /> : null}

      <div className="flex items-center text-xs tabular-nums text-muted-foreground">
        {activityUnknown ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                className="inline-flex min-w-16 items-center justify-end gap-1.5"
                aria-label={lastActiveDetail}
              >
                <span
                  className="size-1.5 shrink-0 rounded-full bg-status-warning"
                  aria-hidden="true"
                />
                <span>{t('components.workspace.cleanup.row.activityUnknownShort', 'Unknown')}</span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {lastActiveDetail}
            </TooltipContent>
          </Tooltip>
        ) : (
          <RowMetric
            label={t('components.workspace.cleanup.browse.lastActive', 'Last active {{value0}}', {
              value0: lastActivityLabel
            })}
            value={lastActivityLabel}
          />
        )}
      </div>

      {showSizeColumn ? (
        <span
          className={cn(
            'min-w-14 shrink-0 text-right text-xs tabular-nums',
            sizeLabel ? 'text-muted-foreground' : 'text-muted-foreground/60'
          )}
        >
          {sizeLabel ?? '—'}
        </span>
      ) : null}

      {hasExpandableDetails ? (
        <RowIconAction
          tooltip={expandLabel}
          ariaLabel={expandLabel}
          ariaExpanded={expanded}
          onClick={() => onToggleExpanded(identity)}
        >
          <ChevronDown className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} />
        </RowIconAction>
      ) : (
        <ActionSlotPlaceholder />
      )}
    </div>
  )
}

function ReviewPill({ reviewInfo }: { reviewInfo: WorkspaceCleanupReviewInfo }): React.JSX.Element {
  const merged = reviewInfo.state === 'merged'
  const stateLabel =
    reviewInfo.state && reviewInfo.state !== 'unknown'
      ? getWorkspaceCleanupReviewStateLabel(reviewInfo.state)
      : null
  const text = stateLabel ? `${reviewInfo.label} · ${stateLabel}` : reviewInfo.label
  const tooltip = getReviewTooltip(reviewInfo)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'inline-flex h-5 max-w-36 shrink-0 items-center truncate rounded-full px-2 text-2xs font-medium',
            merged
              ? 'bg-callout-important/10 text-callout-important'
              : 'bg-muted/50 text-muted-foreground ring-1 ring-inset ring-border/60'
          )}
          aria-label={tooltip}
        >
          <span className="truncate">{text}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

// Self-describing values ("2h ago", "4.8 GB") right-aligned so rows compare down the column.
function RowMetric({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="min-w-16 max-w-24 truncate text-right" aria-label={label}>
          {value}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function RowIconAction({
  icon: Icon,
  children,
  tooltip,
  ariaLabel,
  ariaExpanded,
  className,
  removeTarget,
  onClick
}: {
  icon?: LucideIcon
  children?: React.ReactNode
  tooltip: string
  ariaLabel: string
  ariaExpanded?: boolean
  className?: string
  /** Marks a row's Remove so Back from confirmation can return focus to it. */
  removeTarget?: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={ariaLabel}
          aria-expanded={ariaExpanded}
          className={className}
          data-workspace-cleanup-remove={removeTarget}
          onClick={onClick}
        >
          {Icon ? <Icon className="size-3.5" /> : children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

// Reserve icon-xs slots so metric and action columns line up across rows with different actions.
function ActionSlotPlaceholder(): React.JSX.Element {
  return <span className="size-6 shrink-0" aria-hidden="true" />
}
