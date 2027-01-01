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
  const moved = Boolean(card.windowMarkerOwnerKey)
  const fold = lineageChildCount > 0 && onLineageToggle ? onLineageToggle : null
  const showCount = fold !== null && lineageCollapsed
  const mark = worktreeLineMark(status)
  const display = useAppStoreKey('botSidebarView', (view) => view.workerDisplay)
  const hasProjectBadge = Boolean(useWorktreeLineProjectRepo(display.projectBadge, card.worktree))
  const hasAgentIcon =
    display.agentIcon &&
    Boolean(
      lineAgent(status.slotAgentSignals.lines)?.agent.agentType ?? card.worktree.createdWithAgent
    )
  const workingOnIcon =
    worktreeLineWorkingPlacement({
      mark,
      statusShown: display.status,
      hasProjectBadge,
      hasAgentIcon
    }) !== null
  const endMark = workingOnIcon ? null : mark
  const label =
    mark === 'page-prompt'
      ? t('browserTab.pendingPrompt', 'Page is waiting for a response')
      : mark && getWorktreeStatusLabel(mark)
  const foldDescribedBy = [showCount && countId, mark && markId].filter(Boolean).join(' ')
  // Open in another window: only its end-slot state and fold arrow show, before the window icon.
  if (moved && !endMark && !fold) {
    return null
  }
  const vmState = !moved && status.showStatus ? status.vmState : null
  const offline = !moved && status.offline
  const hasState = Boolean(endMark || vmState || offline)
  const stateShown = hasState && display.status
  // Empty, the slot keeps marks and the fold arrow lined up.
  const time =
    fold || (!moved && (display.timestamp || display.status)) ? (
      <LiveTitleTime
        exceptions={status.exceptions}
        at={display.timestamp && !moved ? status.at : null}
      />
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
        {endMark && label ? (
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
        ) : workingOnIcon ? (
          <span id={markId} hidden>
            {label}
          </span>
        ) : vmState ? (
          <WorktreeCardVmStateBadge
            state={vmState}
            failure={status.vmFailure}
            className="size-3.5 p-0"
          />
        ) : offline ? (
          <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
        ) : null}
      </span>
      {!stateShown && time ? <span className={slotClassName}>{time}</span> : null}
      {!stateShown && !time && card.showDeleteQuickAction && !moved ? (
        // Keep the delete button's slot reserved so hover does not shift or re-truncate the title.
        <span aria-hidden="true" className="block w-5.5 shrink-0" />
      ) : null}
      {fold ? (
        <span className="absolute right-0 flex can-hover:opacity-0 row-end-active:opacity-100">
          <BotRowChevron
            fold={{ open: !lineageCollapsed, name: card.visibleCardTitle, onToggle: fold }}
            describedBy={foldDescribedBy || undefined}
            besideBadge={moved}
          />
        </span>
      ) : null}
    </span>
  )
}
