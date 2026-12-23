import React, { useId } from 'react'
import { Activity } from 'lucide-react'
import { BotRowChevron, BotRowMarkGlyph, type BotRowMark } from '@/components/bots/BotRowText'
import { cn } from '@/lib/class-names'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { CARD_TIME_SLOT_CLASS_NAME, WorktreeCardSlot } from '../slots/WorktreeCardSlot'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import type { TitleStatus } from './worktree-card-title-status'
import { LiveTitleTime, OFFLINE_SLOT_SIGNAL } from './worktree-card-title-time'
import { WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'

type LineMark = BotRowMark | 'monitoring'

/** The most urgent state a one-line card speaks for, hidden agents and folded workers included. */
export function worktreeLineMark(status: TitleStatus | null): LineMark | null {
  if (!status?.showStatus || status.offline || status.vmState) {
    return null
  }
  const claims = (kind: 'needs' | 'failed'): boolean =>
    status.ownAttention === kind || status.exceptions.some((exception) => exception.kind === kind)
  if (claims('needs') || status.pendingBrowserPrompt) {
    return 'permission'
  }
  return claims('failed') ? 'failed' : status.liveWork
}

/** The end of a one-line card: its state, else its time; a card with children folds with the chevron over it. */
export function WorktreeCardLineEnd({
  card,
  status
}: {
  card: WorktreeCardController
  status: TitleStatus
}): React.JSX.Element | null {
  const markId = useId()
  const { lineageChildCount, lineageCollapsed, onLineageToggle } = card
  const fold =
    !card.windowMarkerOwnerKey && lineageChildCount > 0 && onLineageToggle ? onLineageToggle : null
  const mark = worktreeLineMark(status)
  const label = mark && getWorktreeStatusLabel(mark)
  // Open in another window: only its state shows, before the window icon.
  if (card.windowMarkerOwnerKey && !mark) {
    return null
  }
  return (
    <span className="relative flex h-5 shrink-0 items-center gap-1.5 not-can-hover:pr-7">
      {fold && lineageCollapsed ? (
        <span className="text-3xs leading-none text-muted-foreground tabular-nums">
          {lineageChildCount}
        </span>
      ) : null}
      <span className={cn('inline-flex', fold && 'row-end-active:opacity-0')}>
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
            ) : (
              <BotRowMarkGlyph mark={mark} />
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
        ) : (
          <LiveTitleTime exceptions={status.exceptions} at={status.at} />
        )}
      </span>
      {fold ? (
        <span className="absolute right-0 flex can-hover:opacity-0 row-end-active:opacity-100">
          <BotRowChevron
            fold={{ open: !lineageCollapsed, name: card.visibleCardTitle, onToggle: fold }}
            describedBy={mark ? markId : undefined}
          />
        </span>
      ) : null}
    </span>
  )
}
