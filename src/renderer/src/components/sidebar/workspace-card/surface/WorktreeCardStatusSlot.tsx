import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import React from 'react'
import { Bell, GitBranch, Moon } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import '../activity/worktree-card-empty-inputs'
import { FilledBellIcon } from '../identity/worktree-card-glyphs'
import { checksLabel } from '../review/workspace-review-check-label'
import { agentApprovalLabel } from '@/components/agent/status/AgentStateDot'
import StatusIndicator from './StatusIndicator'
import { selectWorktreeAgentActivitySummary } from '../activity/worktree-agent-activity-summary'
import { useWorktreeActivityStatus } from '../activity/use-worktree-activity-status'
import { laneStatusWithLineage } from './worktree-card-lineage-lane-status'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/index'
import {
  selectEphemeralVmWorkspaceRuntime,
  selectEphemeralVmWorkspaceWaking
} from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import { selectIsSleepingWorktree } from '../../workspace-actions/sleep/use-worktree-sleep-state'
import { getEphemeralVmHostState } from '../../../../../../shared/execution-host/execution-host-health'
import { getVmStateLabel, VmStateIcon, WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'
import type { WorktreeCardPrDisplay } from '../review/worktree-card-pr-display'
import {
  getReviewLabel,
  ReviewIcon,
  STALE_REVIEW_SHIMMER
} from '../review/worktree-review-presentation'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import type { WorkspaceReviewChecksSummary } from '../../../../../../shared/workspace-attachments/workspace-review-checks'
import {
  WorkspaceReviewChecksIndicator,
  workspaceReviewChecksLabel
} from '../../workspace-status/presentation/WorkspaceReviewChecksIndicator'

type WorktreeCardStatusSlotProps = {
  worktreeId: string
  /** Replaces the live activity status, for rows that fold it (bots). */
  status?: WorktreeStatus
  showStatus: boolean
  showUnreadAction: boolean
  isUnread: boolean
  /** A browser tab in this workspace is holding a modal prompt until shown. */
  hasHeldBrowserPrompt?: boolean
  /** A collapsed descendant's needs-you, failed or working state; replaces a quieter own status. */
  lineageStatus?: WorktreeStatus | null
  unreadTooltip: string
  onToggleUnread: React.MouseEventHandler<HTMLButtonElement>
  onPointerDown: React.PointerEventHandler<HTMLButtonElement>
  prDisplay?: WorktreeCardPrDisplay | null
  reviewChecks?: WorkspaceReviewChecksSummary
  newCardStyle?: boolean
  hasBranchIdentity?: boolean
  branchIdentityLabel?: string
  /** The review status is the last known one (its WSL host is off). */
  reviewStale?: boolean
  className?: string
}

const QUIET_REVIEW_REPLACEABLE_STATUSES = new Set<WorktreeStatus>(['active', 'done', 'inactive'])
// Missing provider state cannot prove no review exists; label only the branch identity.
function getDefaultBranchIdentityLabel(t: Translate = translate): string {
  return t('auto.components.sidebar.WorktreeCardStatusSlot.branchIdentity', 'Branch')
}
function getSleepingStatusLabel(t: Translate = translate): string {
  return t('auto.components.sidebar.WorktreeCardStatusSlot.sleeping', 'Sleeping')
}
// Offset optically left-heavy branch glyphs to align with centered activity dots.
const compactReviewAndBranchStatusIconClassName = 'size-[13px] translate-x-px'
export const branchStatusIconClassName = `${compactReviewAndBranchStatusIconClassName} text-muted-foreground opacity-70 forced-colors:opacity-100`
// The whole sleeping row is dimmed; extra glyph tint would double-dim it.
const sleepingStatusIconClassName = 'size-[13px] text-muted-foreground'
// Overlay unread on the glyph's corner without widening the lane; the ring separates it from busy glyphs.
// Blue, not amber: the lane already spends yellow and orange on working, pending checks and needs-you.
export const unreadAlertDotClassName =
  'pointer-events-none absolute right-0 bottom-0 size-[6px] rounded-full bg-unread ring-2 ring-worktree-sidebar'

export function getUnreadToggleTooltip(isUnread: boolean): string {
  return isUnread
    ? translate('auto.components.sidebar.useWorktreeCardWorkspaceActions.markRead', 'Mark read')
    : translate('auto.components.sidebar.useWorktreeCardWorkspaceActions.markUnread', 'Mark unread')
}

export function overlayNewCardUnreadStatus(
  status: React.JSX.Element,
  showUnreadAlert: boolean,
  sizeClassName = 'size-5'
): React.JSX.Element {
  if (!showUnreadAlert) {
    return status
  }

  return (
    <span
      data-worktree-status-lane-unread=""
      className={cn('relative inline-flex shrink-0 items-center justify-center', sizeClassName)}
    >
      {status}
      <span data-worktree-unread-alert="" className={unreadAlertDotClassName} aria-hidden="true" />
    </span>
  )
}

function getReviewStatusLabel(review: WorktreeCardPrDisplay, t: Translate = translate): string {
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

export function WorktreeCardStatusSlot({
  worktreeId,
  status: statusOverride,
  showStatus,
  showUnreadAction,
  isUnread,
  hasHeldBrowserPrompt = false,
  lineageStatus = null,
  unreadTooltip,
  onToggleUnread,
  onPointerDown,
  prDisplay = null,
  reviewChecks,
  newCardStyle = false,
  hasBranchIdentity = false,
  branchIdentityLabel,
  reviewStale = false,
  className
}: WorktreeCardStatusSlotProps): React.JSX.Element | null {
  const t = useTranslate()
  const collectionChecks = reviewChecks && reviewChecks.total > 1 ? reviewChecks : undefined
  const isReviewStale = reviewStale || Boolean(collectionChecks?.stale)
  const liveStatus = laneStatusWithLineage(useWorktreeActivityStatus(worktreeId), lineageStatus)
  const status = statusOverride ?? liveStatus
  // One subscription per card: rows mount by the hundreds, and every listener runs on each store write.
  const { isSleeping, vmRuntime, vmWaking, hasApproval } = useAppStore(
    useShallow((state) => ({
      hasApproval: selectWorktreeAgentActivitySummary(state, worktreeId).hasApproval,
      isSleeping: selectIsSleepingWorktree(state, worktreeId),
      vmRuntime: selectEphemeralVmWorkspaceRuntime(state, worktreeId),
      vmWaking: selectEphemeralVmWorkspaceWaking(state, worktreeId)
    }))
  )
  const vmState = vmRuntime ? getEphemeralVmHostState(vmRuntime.status, vmWaking) : null
  const vmFailure = vmRuntime?.failure ?? null
  const indicatorProps = { status, approval: hasApproval } as const
  const statusLabel =
    status === 'permission' && hasApproval
      ? agentApprovalLabel(t)
      : getWorktreeStatusLabel(status) || status
  // Sleeping remains distinct from quiet done/branch/review states; attention keeps its own glyph.
  const canShowSleepingStatus =
    newCardStyle && showStatus && isSleeping && QUIET_REVIEW_REPLACEABLE_STATUSES.has(status)
  const canShowReviewStatus =
    newCardStyle &&
    showStatus &&
    (prDisplay !== null || Boolean(collectionChecks)) &&
    !canShowSleepingStatus &&
    QUIET_REVIEW_REPLACEABLE_STATUSES.has(status)
  const canShowBranchStatus =
    newCardStyle &&
    showStatus &&
    hasBranchIdentity &&
    prDisplay === null &&
    !collectionChecks &&
    !canShowSleepingStatus &&
    QUIET_REVIEW_REPLACEABLE_STATUSES.has(status)
  const passiveStatusLabel = canShowSleepingStatus
    ? getSleepingStatusLabel(t)
    : canShowReviewStatus && collectionChecks
      ? workspaceReviewChecksLabel(collectionChecks, t)
      : canShowReviewStatus && prDisplay
        ? getReviewStatusLabel(prDisplay, t)
        : canShowBranchStatus
          ? (branchIdentityLabel ?? getDefaultBranchIdentityLabel(t))
          : statusLabel
  const reviewLabel =
    isReviewStale && canShowReviewStatus && (collectionChecks || prDisplay)
      ? `${passiveStatusLabel} · ${t('workspace.links.lastKnownStatus', 'Last known status')}`
      : passiveStatusLabel
  const hasAlertDot = isUnread || hasHeldBrowserPrompt
  const pendingPromptLabel = t('browserTab.pendingPrompt', 'Page is waiting for a response')
  const statusWithUnread =
    newCardStyle && isUnread
      ? t('workspace.activity.unreadLabel', '{{status}} · Unread', { status: reviewLabel })
      : reviewLabel
  const passiveStatusAnnouncement = hasHeldBrowserPrompt
    ? `${statusWithUnread} · ${pendingPromptLabel}`
    : statusWithUnread
  // The lane holds the card's only unread dot (agent rows and the folded pill draw none), so it
  // stays on over working/permission glyphs; the corner ring keeps it legible against them.
  const showPassiveAlert = showStatus && (newCardStyle ? hasAlertDot : hasHeldBrowserPrompt)
  const passiveAlertSizeClassName = newCardStyle ? 'size-5' : 'size-4'
  const reviewStaleProps = isReviewStale
    ? { ref: observeOffscreenAnimation, onAnimationStart: handleShimmerAnimationStart }
    : undefined
  const reviewStatusIconClassName = cn(
    compactReviewAndBranchStatusIconClassName,
    // Same last-known treatment as the hover card's reference rows.
    isReviewStale && STALE_REVIEW_SHIMMER
  )
  const branchStatusIcon = <GitBranch className={branchStatusIconClassName} aria-hidden="true" />
  const sleepingStatusIcon = <Moon className={sleepingStatusIconClassName} aria-hidden="true" />
  const passiveStatus = canShowSleepingStatus ? (
    <span className={cn('inline-flex size-5 items-center justify-center p-0.5', className)}>
      {sleepingStatusIcon}
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </span>
  ) : canShowReviewStatus && (collectionChecks || prDisplay) ? (
    <span
      {...reviewStaleProps}
      className={cn('inline-flex size-5 items-center justify-center p-0.5', className)}
    >
      {collectionChecks ? (
        <WorkspaceReviewChecksIndicator
          summary={collectionChecks}
          className={reviewStatusIconClassName}
        />
      ) : prDisplay ? (
        <ReviewIcon review={prDisplay} className={reviewStatusIconClassName} variant="generic" />
      ) : null}
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </span>
  ) : canShowBranchStatus ? (
    <span className={cn('inline-flex size-5 items-center justify-center p-0.5', className)}>
      {branchStatusIcon}
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </span>
  ) : newCardStyle && showStatus ? (
    <>
      <span className={cn('inline-flex size-5 items-center justify-center', className)}>
        <StatusIndicator {...indicatorProps} aria-hidden="true" tooltipSide="right" />
      </span>
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </>
  ) : (
    <>
      <StatusIndicator
        {...indicatorProps}
        aria-hidden="true"
        className={className}
        tooltipSide="right"
      />
      <span className="sr-only">{passiveStatusAnnouncement}</span>
    </>
  )

  const unreadActionEnabled = showUnreadAction && !newCardStyle

  if (!showStatus && !unreadActionEnabled) {
    return null
  }

  // A VM that is not running cannot have live activity; its lifecycle is the row's status.
  // The classic card's unread toggle keeps its button and shows the VM state inside it.
  if (vmState && showStatus && !unreadActionEnabled) {
    return overlayNewCardUnreadStatus(
      <>
        <WorktreeCardVmStateBadge
          state={vmState}
          failure={vmFailure}
          // The classic card's status lane is 16px; match it so titles stay aligned.
          className={cn(!newCardStyle && 'size-4 p-0', className)}
        />
        {hasHeldBrowserPrompt ? <span className="sr-only">{pendingPromptLabel}</span> : null}
      </>,
      showPassiveAlert,
      passiveAlertSizeClassName
    )
  }

  if (!unreadActionEnabled) {
    return overlayNewCardUnreadStatus(passiveStatus, showPassiveAlert, passiveAlertSizeClassName)
  }

  const actionLabel = isUnread
    ? t('auto.components.sidebar.WorktreeCardStatusSlot.markAsRead', 'Mark as read')
    : t('auto.components.sidebar.WorktreeCardStatusSlot.markAsUnread', 'Mark as unread')
  const statusTooltipLabel = vmState ? getVmStateLabel(vmState, t) : passiveStatusLabel
  // A running or blocked turn is newer than the prior turn's unread, so it keeps its glyph and the bell becomes a dot.
  // Monitoring keeps the bell: that turn has ended and its result is waiting for the user.
  const showsUnreadBell =
    isUnread && !(showStatus && !vmState && (status === 'working' || status === 'permission'))
  const tooltip = [
    showStatus && !showsUnreadBell ? statusTooltipLabel : null,
    hasHeldBrowserPrompt ? pendingPromptLabel : null,
    unreadTooltip
  ]
    .filter(Boolean)
    .join(' · ')
  const classicStatusAnnouncement = [
    showStatus ? (vmState ? statusTooltipLabel : statusLabel) : null,
    hasHeldBrowserPrompt ? pendingPromptLabel : null
  ]
    .filter(Boolean)
    .join(' · ')

  const classicAlertDot = (
    <span
      data-worktree-unread-alert=""
      className={cn(
        unreadAlertDotClassName,
        !hasHeldBrowserPrompt &&
          'transition-opacity group-hover/unread:opacity-0 group-focus-within/unread:opacity-0'
      )}
      aria-hidden="true"
    />
  )

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-workspace-board-preserve-open=""
            onPointerDown={onPointerDown}
            onClick={onToggleUnread}
            className={cn(
              'group/unread relative flex cursor-pointer items-center justify-center rounded transition-all',
              newCardStyle && showStatus ? 'size-5' : 'size-4',
              'hover:bg-accent/80 active:scale-95',
              'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              className
            )}
            aria-label={actionLabel}
          >
            {newCardStyle ? (
              showStatus && canShowReviewStatus && prDisplay ? (
                <span
                  {...reviewStaleProps}
                  className="inline-flex size-5 items-center justify-center p-0.5"
                >
                  <ReviewIcon
                    review={prDisplay}
                    className={reviewStatusIconClassName}
                    variant="generic"
                  />
                </span>
              ) : showStatus && canShowBranchStatus ? (
                <span className="inline-flex size-5 items-center justify-center p-0.5">
                  {branchStatusIcon}
                </span>
              ) : showStatus ? (
                <StatusIndicator {...indicatorProps} aria-hidden="true" showTooltip={false} />
              ) : (
                <span className="sr-only">{actionLabel}</span>
              )
            ) : showsUnreadBell ? (
              <>
                <FilledBellIcon
                  className="size-[13px] text-unread-bell drop-shadow-sm"
                  data-status-glyph-ink="bell"
                />
                {hasHeldBrowserPrompt ? classicAlertDot : null}
              </>
            ) : showStatus ? (
              <>
                {vmState ? (
                  <span className="inline-flex transition-opacity group-hover/unread:opacity-0 group-focus-within/unread:opacity-0">
                    <VmStateIcon state={vmState} />
                  </span>
                ) : (
                  <StatusIndicator
                    {...indicatorProps}
                    aria-hidden="true"
                    showTooltip={false}
                    className="transition-opacity group-hover/unread:opacity-0 group-focus-within/unread:opacity-0"
                  />
                )}
                {isUnread ? (
                  <>
                    <FilledBellIcon className="absolute size-[13px] text-unread-bell opacity-0 drop-shadow-sm transition-opacity group-hover/unread:opacity-100 group-focus-within/unread:opacity-100" />
                    {classicAlertDot}
                  </>
                ) : (
                  <>
                    <Bell className="absolute size-3 text-muted-foreground/40 opacity-0 transition-opacity group-hover/unread:opacity-100 group-focus-within/unread:opacity-100" />
                    {hasHeldBrowserPrompt ? classicAlertDot : null}
                  </>
                )}
              </>
            ) : (
              <>
                <Bell className="size-3 text-muted-foreground/40 can-hover:opacity-0 transition-opacity group-hover:opacity-100 group-hover/unread:opacity-100 group-focus-within/unread:opacity-100" />
                {hasHeldBrowserPrompt ? classicAlertDot : null}
              </>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          <span>{tooltip}</span>
        </TooltipContent>
      </Tooltip>
      {classicStatusAnnouncement ? (
        <span className="sr-only">{classicStatusAnnouncement}</span>
      ) : null}
    </>
  )
}
