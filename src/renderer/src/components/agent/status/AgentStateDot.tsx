import React from 'react'
import { Activity, Check, CircleCheck, CircleDashed, CircleStop, Shield } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import {
  AgentProgressRing,
  formatAgentProgressPercent,
  type AgentProgressRingTone
} from '@/components/agent/status/AgentProgressRing'
import {
  StateIndicatorTooltip,
  type StateIndicatorTooltipSide
} from '@/components/agent/status/StateIndicatorTooltip'
import type { AgentListStatus } from '../../../../../shared/agent-status/presentation/agent-list-status'

// Share state glyphs across agent surfaces. Keep the agent identity icon separate; completion uses a check while sidebar StatusIndicator uses an emerald dot/tooltip.

export type AgentDotState = AgentListStatus

/** Return the accessible label shared by every visual agent-state marker. Pass the render's t
 *  where a memoized caller must follow a language switch. */
export function agentStateLabel(state: AgentDotState, t: Translate = translate): string {
  switch (state) {
    case 'working':
      return t('auto.components.AgentStateDot.working', 'Working')
    case 'monitoring':
      return t('auto.components.AgentStateDot.monitoring', 'Monitoring background tasks')
    case 'blocked':
      return t('auto.components.AgentStateDot.blocked', 'Blocked')
    case 'waiting':
      return t('auto.components.AgentStateDot.waiting', 'Waiting for input')
    case 'interrupted':
      return t('auto.components.AgentStateDot.interrupted', 'Interrupted')
    case 'failed':
      return t('auto.components.AgentStateDot.failed', 'Failed')
    case 'done':
      return t('auto.components.AgentStateDot.done', 'Done')
    case 'idle':
      return t('auto.components.AgentStateDot.idle', 'Idle')
    case 'unverifiable':
      return t('auto.components.AgentStateDot.unverifiable', 'No recent update')
    case 'unconfirmed':
      return t('auto.components.AgentStateDot.unconfirmed', 'Couldn’t confirm')
    case 'permission':
      return t('auto.components.AgentStateDot.permission', 'Needs attention')
  }
}

/** Label for a wait that needs the user's approval; shared by AgentStateDot and the sidebar. */
export function agentApprovalLabel(t: Translate = translate): string {
  return t('auto.components.AgentStateDot.approval', 'Needs approval')
}

type Props = {
  state: AgentDotState
  size?: 'sm' | 'md'
  className?: string
  /** Overrides the hover tooltip; null suppresses it for an existing tooltip. */
  title?: string | null
  tooltipSide?: StateIndicatorTooltipSide
  /** Program-reported 0–100; live states then draw a filling ring instead of the spinner/glyph. */
  progress?: number
  /** Unread completion uses an emerald CircleCheck and announces unread; read completions settle to a neutral Check. */
  unread?: boolean
  /** The wait is an approval request: a needs-you state draws the shield instead of the question mark. */
  approval?: boolean
}

type ProgressRing = { tone: AgentProgressRingTone; percent: number }

// Finished rows’ last percentages must not imply work remains in flight.
function progressRing(state: AgentDotState, progress: number | undefined): ProgressRing | null {
  if (progress === undefined) {
    return null
  }
  if (state === 'working') {
    return { tone: 'working', percent: progress }
  }
  return state === 'waiting' || state === 'blocked' || state === 'permission'
    ? { tone: 'attention', percent: progress }
    : null
}

function withRingPercent(baseLabel: string, ring: ProgressRing | null): string {
  return ring ? `${baseLabel} · ${formatAgentProgressPercent(ring.percent)}` : baseLabel
}

/** A state's label, with the percentage only when AgentStateDot draws a progress ring for it. */
export function agentStateProgressLabel(
  state: AgentDotState,
  progress: number | undefined,
  baseLabel: string = agentStateLabel(state)
): string {
  return withRingPercent(baseLabel, progressRing(state, progress))
}

/** Render the compact state glyph used by agent rows and terminal tabs. */
export const AgentStateDot = React.memo(function AgentStateDot({
  state,
  size = 'sm',
  className,
  title,
  tooltipSide,
  progress,
  unread = false,
  approval = false
}: Props): React.JSX.Element {
  const t = useTranslate()
  const box = size === 'md' ? 'h-3 w-3' : 'h-2.5 w-2.5'
  const inner = size === 'md' ? 'size-2' : 'size-1.5'
  // The ring fills the box like the check and question glyphs; smaller it read as a blob.
  const spinnerPx = size === 'md' ? 12 : 10
  const icon = size === 'md' ? 'size-3' : 'size-2.5'
  const isApproval =
    approval && (state === 'permission' || state === 'waiting' || state === 'blocked')
  const ring = isApproval ? null : progressRing(state, progress)
  const announceUnread = unread && state === 'done'
  // Pass t: React Compiler caches these on their inputs, so module translate() would keep the old language.
  const stateLabel = agentStateLabel(state, t)
  const label = announceUnread
    ? t('workspace.activity.unreadLabel', '{{status}} · Unread', {
        status: stateLabel
      })
    : withRingPercent(isApproval ? agentApprovalLabel(t) : stateLabel, ring)
  const tooltipLabel = title === null ? null : (title ?? label)

  let indicator: React.JSX.Element

  if (ring) {
    // Announce the label once on the progressbar itself.
    indicator = (
      <span className={cn('inline-flex shrink-0 items-center justify-center', box, className)}>
        <AgentProgressRing percent={ring.percent} tone={ring.tone} label={label} className={icon} />
      </span>
    )
  } else if (state === 'working') {
    indicator = (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
        aria-label={stateLabel}
      >
        <AgentWorkingSpinner size={spinnerPx} />
      </span>
    )
  } else if (state === 'monitoring') {
    indicator = (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
        aria-label={stateLabel}
      >
        <Activity
          className={cn('text-agent-working-text', icon)}
          strokeWidth={2.4}
          aria-hidden="true"
        />
      </span>
    )
  } else if (state === 'done') {
    // Unread completions stand out in emerald; read completions settle quietly.
    indicator = (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
        aria-label={label}
      >
        {unread ? (
          <CircleCheck className={cn('text-emerald-500', icon)} aria-hidden="true" />
        ) : (
          <Check className={cn('text-muted-foreground/75', icon)} aria-hidden="true" />
        )}
      </span>
    )
  } else if (state === 'interrupted') {
    // User Stop is muted, not a fault or completion.
    indicator = (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
        aria-label={stateLabel}
      >
        <CircleStop className={cn('text-muted-foreground/75', icon)} aria-hidden="true" />
      </span>
    )
  } else if (state === 'unverifiable' || state === 'unconfirmed') {
    // A dashed amber ring reports missing evidence without claiming progress or completion.
    indicator = (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
        aria-label={stateLabel}
      >
        <CircleDashed className={cn('text-amber-500', icon)} aria-hidden="true" />
      </span>
    )
  } else if (state === 'permission' || state === 'waiting' || state === 'blocked') {
    // Blocked waits on the user like waiting/permission, so it shares the needs-you glyph; red stays for failed.
    indicator = (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
        aria-label={isApproval ? agentApprovalLabel(t) : stateLabel}
      >
        {isApproval ? (
          <Shield className={cn('text-agent-question', icon)} aria-hidden="true" />
        ) : (
          <AgentQuestionIcon className={icon} />
        )}
      </span>
    )
  } else {
    indicator = (
      <span
        className={cn('inline-flex shrink-0 items-center justify-center', box, className)}
        aria-label={stateLabel}
      >
        <span
          className={cn(
            'block rounded-full',
            inner,
            state === 'failed'
              ? 'bg-destructive'
              : 'border border-muted-foreground/60 bg-transparent'
          )}
        />
      </span>
    )
  }

  return (
    <StateIndicatorTooltip label={tooltipLabel} side={tooltipSide}>
      {indicator}
    </StateIndicatorTooltip>
  )
})
