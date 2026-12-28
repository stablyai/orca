import React, { useId } from 'react'
import { Activity } from 'lucide-react'
import { BotRowChevron, BotRowMarkGlyph } from '@/components/bots/sidebar/rows/BotRowText'
import { workerDockWorkerCount } from '@/components/native-chat/tools/tasks/dock/worker-dock-labels'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { lineAgent } from './WorktreeCardLineAgent'
import {
  useWorktreeLineProjectRepo,
  worktreeLineMark,
  worktreeLineWorkingPlacement
} from './WorktreeCardLineWorkingBadge'
import { CARD_TIME_SLOT_CLASS_NAME, WorktreeCardSlot } from '../slots/WorktreeCardSlot'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import type { TitleStatus } from './worktree-card-title-status'
import { LiveTitleTime, OFFLINE_SLOT_SIGNAL } from './worktree-card-title-time'
import { WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'

export { worktreeLineMark }

type WorktreeCardLineEndCard = Pick<
  WorktreeCardController,
  | 'worktree'
  | 'visibleCardTitle'
  | 'windowMarkerOwnerKey'
  | 'lineageChildCount'
  | 'lineageCollapsed'
  | 'onLineageToggle'
  | 'showDeleteQuickAction'
>

function WorktreeCardLineEndState({
  endMark,
  workingOnIcon,
  label,
  markId,
  status
}: {
  endMark: ReturnType<typeof worktreeLineMark>
  workingOnIcon: boolean
  label: string | null
  markId: string
  status: TitleStatus
}): React.JSX.Element | null {
  if (endMark && label) {
    return (
      <span
        id={markId}
        role="img"
        aria-label={label}
        title={label}
        data-worktree-card-slot={endMark}
        className={CARD_TIME_SLOT_CLASS_NAME}
      >
        {endMark === 'monitoring' ? (
          <Activity
            className="size-3 text-agent-working-text"
            strokeWidth={2.4}
            aria-hidden="true"
          />
        ) : (
          <BotRowMarkGlyph mark={endMark === 'page-prompt' ? 'permission' : endMark} />
        )}
      </span>
    )
  }
  if (workingOnIcon && label) {
    return (
      <span id={markId} className="sr-only">
        {label}
      </span>
    )
  }
  if (status.vmState && status.showStatus) {
    return (
      <WorktreeCardVmStateBadge
        state={status.vmState}
        failure={status.vmFailure}
        className="size-3.5 p-0"
      />
    )
  }
  if (status.offline) {
    return <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
  }
  return null
}

/** The end of a one-line card: its state, else its time; a card with children folds with the chevron over it. */
export function WorktreeCardLineEnd({
  card,
  status
}: {
  card: WorktreeCardLineEndCard
  status: TitleStatus
}): React.JSX.Element | null {
  const t = useTranslate()
  const markId = useId()
  const countId = useId()
  const { lineageChildCount, lineageCollapsed, onLineageToggle } = card
  const fold =
    !card.windowMarkerOwnerKey && lineageChildCount > 0 && onLineageToggle ? onLineageToggle : null
  const showCount = fold !== null && lineageCollapsed
  const mark = worktreeLineMark(status)
  const display = useAppStoreKey('botSidebarView', (view) => view.workerDisplay)
  const hasProjectBadge = Boolean(useWorktreeLineProjectRepo(display.projectBadge, card.worktree))
  const hasAgentIcon =
    display.agentIcon &&
    Boolean(
      lineAgent(status.slotAgentSignals.lines)?.agent.agentType ?? card.worktree.createdWithAgent
    )
  const workingPlacement = worktreeLineWorkingPlacement({
    mark,
    statusShown: display.status,
    hasProjectBadge,
    hasAgentIcon
  })
  const workingOnIcon = workingPlacement === 'project' || workingPlacement === 'agent'
  const endMark = workingOnIcon ? null : mark
  const label =
    mark === 'page-prompt'
      ? t('browserTab.pendingPrompt', 'Page is waiting for a response')
      : mark && getWorktreeStatusLabel(mark)
  const foldDescribedBy = [showCount && countId, mark && label && markId].filter(Boolean).join(' ')
  // Open in another window: only its end-slot state shows, before the window icon.
  if (card.windowMarkerOwnerKey && !endMark) {
    return null
  }
  const hasState = Boolean(endMark || (status.vmState && status.showStatus) || status.offline)
  const stateShown = hasState && display.status
  // Empty, the slot keeps marks and the fold arrow lined up.
  const time =
    !card.windowMarkerOwnerKey && (display.timestamp || display.status || fold) ? (
      <LiveTitleTime exceptions={status.exceptions} at={display.timestamp ? status.at : null} />
    ) : null
  const slotClassName = cn('inline-flex', fold && 'row-end-active:opacity-0')
  return (
    <span
      className={
        stateShown || time
          ? 'relative flex h-5 shrink-0 items-center gap-1.5 not-can-hover:pr-7'
          : 'contents'
      }
    >
      {showCount ? (
        <span className="text-3xs leading-none text-muted-foreground tabular-nums">
          <span aria-hidden="true">{lineageChildCount}</span>
          <span id={countId} className="sr-only">
            {workerDockWorkerCount(t, lineageChildCount)}
          </span>
        </span>
      ) : null}
      <span className={stateShown ? slotClassName : 'sr-only'}>
        <WorktreeCardLineEndState
          endMark={endMark}
          workingOnIcon={workingOnIcon}
          label={label}
          markId={markId}
          status={status}
        />
      </span>
      {!stateShown && time ? <span className={slotClassName}>{time}</span> : null}
      {!stateShown && !time && card.showDeleteQuickAction && !card.windowMarkerOwnerKey ? (
        // Room for the delete button, on the same hover and focus that show it.
        <span className="hidden w-5.5 group-focus-within/worktree-card:block group-hover/worktree-card:block" />
      ) : null}
      {fold ? (
        <span className="absolute right-0 flex can-hover:opacity-0 row-end-active:opacity-100">
          <BotRowChevron
            fold={{ open: !lineageCollapsed, name: card.visibleCardTitle, onToggle: fold }}
            describedBy={foldDescribedBy || undefined}
          />
        </span>
      ) : null}
    </span>
  )
}
