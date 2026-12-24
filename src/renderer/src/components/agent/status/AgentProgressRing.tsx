import React from 'react'
import { cn } from '@/lib/class-names'

export type AgentProgressRingTone = 'working' | 'attention' | 'failed' | 'paused'

const TONE_CLASS: Record<AgentProgressRingTone, string> = {
  working: 'text-agent-working',
  attention: 'text-agent-question',
  failed: 'text-destructive',
  paused: 'text-muted-foreground'
}

// Why a floor: a 1% arc on a small ring is invisible, which reads as "no progress shown".
const MIN_VISIBLE_PERCENT = 8

function clampPercent(percent: number): number {
  return Math.min(100, Math.max(0, Math.round(percent)))
}

/** Fill clockwise from 12 o’clock at glyph size. Butt caps avoid overstating short arcs. */
export function AgentProgressRing({
  percent,
  tone = 'working',
  label,
  className
}: {
  /** 0–100; null draws a full ring and announces no value. */
  percent: number | null
  tone?: AgentProgressRingTone
  /** Accessible name; defaults to the bare percentage. */
  label?: string
  className?: string
}): React.JSX.Element {
  const clamped = clampPercent(percent ?? 100)
  const arc = clamped === 0 ? 0 : Math.max(MIN_VISIBLE_PERCENT, clamped)
  return (
    <svg
      viewBox="0 0 16 16"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : clamped}
      aria-label={label ?? (percent === null ? undefined : formatAgentProgressPercent(clamped))}
      data-agent-progress-ring=""
      className={cn('block shrink-0 -rotate-90', TONE_CLASS[tone], className)}
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.25}
        strokeWidth={3}
      />
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth={3}
        pathLength={100}
        strokeDasharray={`${arc} 100`}
        className="transition-[stroke-dasharray] duration-500 ease-out motion-reduce:transition-none"
      />
    </svg>
  )
}

export function formatAgentProgressPercent(percent: number): string {
  return `${clampPercent(percent)}%`
}
