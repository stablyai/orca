import React from 'react'
import { Activity, Moon } from 'lucide-react'
import { useNow } from '@/lib/window-activity/use-now'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { SlotException } from '../slots/worktree-card-slot-signal'
import {
  WorktreeCardSlot,
  WorktreeCardStatusPill,
  WorktreeCardTitlePills,
  WorktreeCardTitleTime
} from '../slots/WorktreeCardSlot'
import { WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'
import { useWorktreeCardTitleStatus } from './worktree-card-title-status'

const OFFLINE_SLOT_SIGNAL = { kind: 'offline' } as const
const OWN_NEEDS_PILL = { kind: 'needs', count: 1 } as const
const OWN_FAILED_PILL = { kind: 'failed' } as const

// v2 has no status lane, so this row is the only place the unread dot can sit.
function TitleUnreadDot(): React.JSX.Element {
  const t = useTranslate()
  const label = t('sidebar.cardSlot.unread', 'Unread result')
  return (
    <span
      data-worktree-unread-alert=""
      title={label}
      className="inline-flex size-3.5 shrink-0 items-center justify-center"
      aria-hidden="true"
    >
      <span className="size-1.5 rounded-full bg-unread" />
    </span>
  )
}

/** Subscribes to the 30s clock only when a card has a timestamp to format. */
function LiveTitleTime({
  exceptions,
  at
}: {
  exceptions: readonly SlotException[]
  at: number | null
}): React.JSX.Element {
  const now = useNow(30_000, at !== null)
  return <WorktreeCardTitleTime exceptions={exceptions} at={at} now={now} />
}

/** The title row's right edge: status (Needs you / Failed / VM state / working / offline) + time. */
export function WorktreeCardTitleStatus(): React.JSX.Element | null {
  const status = useWorktreeCardTitleStatus()
  const t = useTranslate()
  if (!status) {
    return null
  }
  if (!status.v2) {
    return status.offline ? (
      <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
    ) : (
      <>
        <WorktreeCardTitlePills
          exceptions={status.exceptions}
          resolveTargets={status.resolveTargets}
        />
        <LiveTitleTime exceptions={status.exceptions} at={status.at} />
      </>
    )
  }
  // Not a jump trigger: with no agent row to open, a click falls through to the card.
  const ownPill =
    status.ownAttention === null || status.exceptions.some((e) => e.kind === status.ownAttention)
      ? null
      : status.ownAttention === 'needs'
        ? OWN_NEEDS_PILL
        : OWN_FAILED_PILL
  const hasLoudPill =
    status.ownAttention !== null ||
    status.exceptions.some((e) => e.kind === 'needs' || e.kind === 'failed')
  const showLiveWorkInTimeSlot =
    status.showStatus &&
    !status.vmState &&
    !status.offline &&
    !hasLoudPill &&
    status.liveWork !== null
  const pendingPromptLabel = t('browserTab.pendingPrompt', 'Page is waiting for a response')
  const workingLabel = t('sidebar.cardSlot.working', 'Working')
  const monitoringLabel = t('sidebar.cardSlot.monitoring', 'Monitoring')
  const sleepingLabel = t('auto.components.sidebar.WorktreeCardStatusSlot.sleeping', 'Sleeping')
  return (
    <>
      {status.showStatus ? (
        <>
          {status.pendingBrowserPrompt ? (
            <span
              role="img"
              aria-label={pendingPromptLabel}
              title={pendingPromptLabel}
              className="inline-flex size-3.5 shrink-0 items-center justify-center"
            >
              <AgentQuestionIcon className="size-3.5 shrink-0" />
            </span>
          ) : null}
          {status.vmState ? (
            <WorktreeCardVmStateBadge
              state={status.vmState}
              failure={status.vmFailure}
              className="size-3.5 p-0"
            />
          ) : status.offline ? (
            <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
          ) : (
            <>
              {ownPill?.kind === 'needs' ? <WorktreeCardStatusPill signal={ownPill} /> : null}
              <WorktreeCardTitlePills
                exceptions={status.exceptions}
                resolveTargets={status.resolveTargets}
              />
              {ownPill?.kind === 'failed' ? <WorktreeCardStatusPill signal={ownPill} /> : null}
              {!hasLoudPill && status.liveWork === null && status.sleeping ? (
                <span
                  role="img"
                  aria-label={sleepingLabel}
                  title={sleepingLabel}
                  className="inline-flex size-3.5 shrink-0 items-center justify-center"
                >
                  <Moon className="size-3 text-muted-foreground" aria-hidden="true" />
                </span>
              ) : null}
            </>
          )}
        </>
      ) : status.offline ? (
        // Why: a disconnected bot line hides live status but must still say it is offline.
        <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
      ) : null}
      {/* Why: the lane dot is hidden when status is off, so this dot follows the same setting. */}
      {status.showStatus && status.unread ? <TitleUnreadDot /> : null}
      {showLiveWorkInTimeSlot ? (
        <span
          role="img"
          aria-label={status.liveWork === 'working' ? workingLabel : monitoringLabel}
          title={status.liveWork === 'working' ? workingLabel : monitoringLabel}
          data-worktree-card-slot={status.liveWork}
          className="inline-flex min-w-[2.5em] shrink-0 items-center justify-end text-3xs leading-none"
        >
          {status.liveWork === 'working' ? (
            <AgentWorkingSpinner size={12} />
          ) : (
            <Activity
              className="size-3 text-agent-working-text"
              strokeWidth={2.4}
              aria-hidden="true"
            />
          )}
        </span>
      ) : !status.offline || (status.showStatus && status.vmState) ? (
        <LiveTitleTime exceptions={status.exceptions} at={status.at} />
      ) : null}
    </>
  )
}
