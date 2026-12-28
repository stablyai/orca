import React, { useId } from 'react'
import { Activity, CircleCheck } from 'lucide-react'
import {
  BotRowChevron,
  BotRowMarkGlyph,
  type BotRowMark
} from '@/components/bots/sidebar/rows/BotRowText'
import { workerDockWorkerCount } from '@/components/native-chat/tools/tasks/dock/worker-dock-labels'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getCompletedWorktreeStatusLabel,
  getWorktreeStatusLabel
} from '@/lib/workspace/activity/worktree-status'
import { CARD_TIME_SLOT_CLASS_NAME, WorktreeCardSlot } from '../slots/WorktreeCardSlot'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import type { TitleStatus } from './worktree-card-title-status'
import { LiveTitleTime, OFFLINE_SLOT_SIGNAL } from './worktree-card-title-time'
import { WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'

type LineMark = BotRowMark | 'monitoring' | 'page-prompt' | 'completed'

/** The most urgent state a one-line card speaks for, hidden agents and folded workers included. */
export function worktreeLineMark(status: TitleStatus | null): LineMark | null {
  if (!status?.showStatus || status.offline || status.vmState) {
    return null
  }
  const claims = (kind: 'needs' | 'failed'): boolean =>
    status.ownAttention === kind || status.exceptions.some((exception) => exception.kind === kind)
  if (claims('needs')) {
    return 'permission'
  }
  if (claims('failed')) {
    return 'failed'
  }
  if (status.pendingBrowserPrompt) {
    return 'page-prompt'
  }
  if (status.liveWork) {
    return status.liveWork
  }
  return status.completed ? 'completed' : null
}

/** The end of a one-line card: its state, else its time; a card with children folds with the chevron over it. */
export function WorktreeCardLineEnd({
  card,
  status
}: {
  card: WorktreeCardController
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
  const label =
    mark === 'page-prompt'
      ? t('browserTab.pendingPrompt', 'Page is waiting for a response')
      : mark === 'completed'
        ? getCompletedWorktreeStatusLabel()
        : mark && getWorktreeStatusLabel(mark)
  const foldDescribedBy = [showCount && countId, mark && markId].filter(Boolean).join(' ')
  const display = useAppStoreKey('botSidebarView', (view) => view.workerDisplay)
  // Open in another window: only its state shows, before the window icon.
  if (card.windowMarkerOwnerKey && !mark) {
    return null
  }
  const hasState = Boolean(mark || (status.vmState && status.showStatus) || status.offline)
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
        {mark && label ? (
          <span
            id={markId}
            role="img"
            aria-label={label}
            title={label}
            data-worktree-card-slot={mark}
            className={CARD_TIME_SLOT_CLASS_NAME}
          >
            {mark === 'monitoring' ? (
              <Activity
                className="size-3 text-agent-working-text"
                strokeWidth={2.4}
                aria-hidden="true"
              />
            ) : mark === 'completed' ? (
              <CircleCheck
                className="size-3 text-status-success"
                strokeWidth={2.2}
                aria-hidden="true"
              />
            ) : (
              <BotRowMarkGlyph mark={mark === 'page-prompt' ? 'permission' : mark} />
            )}
          </span>
        ) : status.vmState && status.showStatus ? (
          <WorktreeCardVmStateBadge
            state={status.vmState}
            failure={status.vmFailure}
            className="size-3.5 p-0"
          />
        ) : status.offline ? (
          <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
        ) : null}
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
