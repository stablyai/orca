import React from 'react'
import { Activity, Check, CircleCheck, CircleDashed, CircleStop } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { useTranslate } from '@/i18n/use-translate'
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
import type { AgentListStatus } from '#shared/agent-status/presentation/agent-list-status'

// Share state glyphs across agent surfaces. Keep the agent identity icon separate; completion uses a check while sidebar StatusIndicator uses an emerald dot/tooltip.

export type AgentDotState = AgentListStatus

// The ring fills the box like the check and question glyphs; smaller it read as a blob.
const SIZES = {
  sm: { box: 'h-2.5 w-2.5', inner: 'size-1.5', spinnerPx: 10, icon: 'size-2.5' },
  md: { box: 'h-3 w-3', inner: 'size-2', spinnerPx: 12, icon: 'size-3' },
  lg: { box: 'h-3.5 w-3.5', inner: 'size-2', spinnerPx: 12, icon: 'size-3.5' }
}

type Props = {
  state: AgentDotState
  size?: keyof typeof SIZES
  className?: string
  /** Overrides the hover tooltip; null suppresses it for an existing tooltip. */
  title?: string | null
  tooltipSide?: StateIndicatorTooltipSide
  /** Program-reported 0–100; live states then draw a filling ring instead of the spinner/glyph. */
  progress?: number
  /** Compact rows can name and illustrate the call inside the working ring. */
  workingTool?: { name: string; icon: React.JSX.Element }
  /** Unread completion uses an emerald CircleCheck and announces unread; read completions settle to a neutral Check. */
  unread?: boolean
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
  workingTool,
  unread = false
}: Props): React.JSX.Element {
  const t = useTranslate()
  const { box, inner, spinnerPx, icon } = SIZES[size]
  const ring = progressRing(state, progress)
  const announceUnread = unread && state === 'done'
  // Pass t: React Compiler caches these on their inputs, so module translate() would keep the old language.
  const tool = state === 'working' && !ring ? workingTool : undefined
  const baseLabel = agentStateLabel(state, t)
  const stateLabel = tool ? `${baseLabel} · ${tool.name}` : baseLabel
  const label = announceUnread
    ? t('workspace.activity.unreadLabel', '{{status}} · Unread', {
        status: stateLabel
      })
    : withRingPercent(stateLabel, ring)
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
        className={cn(
          'inline-flex shrink-0 items-center justify-center',
          tool && 'relative',
          box,
          className
        )}
        role={tool ? 'img' : undefined}
        aria-label={stateLabel}
      >
        {tool ? (
          <>
            <AgentWorkingSpinner className="absolute size-3.5" ringClassName="border" />
            {tool.icon}
          </>
        ) : (
          <AgentWorkingSpinner size={spinnerPx} />
        )}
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
        <CircleStop
          className={cn('text-muted-foreground/75', size === 'lg' && '[&_rect]:fill-current', icon)}
          aria-hidden="true"
        />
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
        aria-label={stateLabel}
      >
        <AgentQuestionIcon className={icon} />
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
