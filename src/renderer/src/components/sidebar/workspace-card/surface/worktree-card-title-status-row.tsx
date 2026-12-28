import React from 'react'
import { Activity, CircleCheck, Moon } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { useTranslate } from '@/i18n/use-translate'
import { getCompletedWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import {
  CardWorkingSpinner,
  WorktreeCardSlot,
  WorktreeCardStatusPill,
  WorktreeCardTitlePills
} from '../slots/WorktreeCardSlot'
import { LiveTitleTime, OFFLINE_SLOT_SIGNAL } from './worktree-card-title-time'
import { WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'
import { useWorktreeCardTitleStatus } from './worktree-card-title-status'

const OWN_NEEDS_PILL = { kind: 'needs', count: 1 } as const
const OWN_FAILED_PILL = { kind: 'failed' } as const

function QuietTitleMark({
  sleeping,
  completed,
  sleepingLabel,
  completedLabel
}: {
  sleeping: boolean
  completed: boolean
  sleepingLabel: string
  completedLabel: string
}): React.JSX.Element | null {
  // Completed outranks sleep: once a settled worker closes its terminal, the quiet row is asleep.
  if (completed) {
    return (
      <span
        role="img"
        aria-label={completedLabel}
        title={completedLabel}
        data-worktree-card-slot="completed"
        className="inline-flex size-3.5 shrink-0 items-center justify-center"
      >
        <CircleCheck className="size-3 text-status-success" aria-hidden="true" />
      </span>
    )
  }
  if (sleeping) {
    return (
      <span
        role="img"
        aria-label={sleepingLabel}
        title={sleepingLabel}
        className="inline-flex size-3.5 shrink-0 items-center justify-center"
      >
        <Moon className="size-3 text-muted-foreground" aria-hidden="true" />
      </span>
    )
  }
  return null
}

/** The title row's right edge: loud status pill / working / offline (covering time), else time. */
export function WorktreeCardTitleStatus({
  moved = false
}: {
  /** Open in another window: only needs you, failed and live work show, and none of them jumps. */
  moved?: boolean
}): React.JSX.Element | null {
  const status = useWorktreeCardTitleStatus()
  const t = useTranslate()
  if (!status || (moved && (status.offline || status.vmState))) {
    return null
  }
  const hasExceptionPill = status.exceptions.some((e) => e.kind === 'needs' || e.kind === 'failed')
  if (!status.v2 && !moved) {
    return status.offline ? (
      <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
    ) : hasExceptionPill ? (
      <WorktreeCardTitlePills
        exceptions={status.exceptions}
        resolveTargets={status.resolveTargets}
      />
    ) : (
      <LiveTitleTime exceptions={status.exceptions} at={status.at} />
    )
  }
  // Not a jump trigger: with no agent row to open, a click falls through to the card.
  const ownPill =
    status.ownAttention === null || status.exceptions.some((e) => e.kind === status.ownAttention)
      ? null
      : status.ownAttention === 'needs'
        ? OWN_NEEDS_PILL
        : OWN_FAILED_PILL
  const hasLoudPill = status.ownAttention !== null || hasExceptionPill
  const showLoudPills = status.showStatus && !status.vmState && !status.offline && hasLoudPill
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
  const completedLabel = getCompletedWorktreeStatusLabel()
  const showQuietMark = !hasLoudPill && status.liveWork === null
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
                resolveTargets={moved ? null : status.resolveTargets}
              />
              {ownPill?.kind === 'failed' ? <WorktreeCardStatusPill signal={ownPill} /> : null}
              {showQuietMark ? (
                <QuietTitleMark
                  sleeping={status.sleeping}
                  completed={status.completed && !status.pendingBrowserPrompt}
                  sleepingLabel={sleepingLabel}
                  completedLabel={completedLabel}
                />
              ) : null}
            </>
          )}
        </>
      ) : status.offline ? (
        // Why: a disconnected bot line hides live status but must still say it is offline.
        <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
      ) : null}
      {showLiveWorkInTimeSlot ? (
        <span
          role="img"
          aria-label={status.liveWork === 'working' ? workingLabel : monitoringLabel}
          title={status.liveWork === 'working' ? workingLabel : monitoringLabel}
          data-worktree-card-slot={status.liveWork}
          className={cn(
            'inline-flex shrink-0 items-center justify-end text-3xs leading-none',
            !moved && 'min-w-[2.5em]'
          )}
        >
          {status.liveWork === 'working' ? (
            <CardWorkingSpinner />
          ) : (
            <Activity
              className="size-3 text-agent-working-text"
              strokeWidth={2.4}
              aria-hidden="true"
            />
          )}
        </span>
      ) : !moved && !showLoudPills && (!status.offline || (status.showStatus && status.vmState)) ? (
        <LiveTitleTime exceptions={status.exceptions} at={status.at} />
      ) : null}
    </>
  )
}
