import React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { getDisplayedUsagePercentage } from '../../../../shared/agent-usage/display/usage-percentage-display'
import {
  usagePaceMarkerPercent,
  usageWindowPaceBand
} from '../../../../shared/agent-usage/display/usage-pace'
import { getProviderDisplayName } from '../../../../shared/agent-usage/display/usage-provider-windows'
import { ProviderIcon } from '../status-bar/usage/provider-usage-labels'
import {
  USAGE_PACE_BAND_TEXT_CLASS,
  usageResetLabel,
  usageWindowLengthLabel
} from './usage-indicator-labels'
import type { UsageIndicatorReading, UsageIndicatorState } from './use-usage-indicator-providers'

/** Fits the 40px app rail with room for the focus ring. */
export const USAGE_RING_SIZE = 34
const STROKE = 3
const CENTER = USAGE_RING_SIZE / 2
const RADIUS = (USAGE_RING_SIZE - STROKE) / 2
// Open at the bottom, like the phone's rail rings, so the percent sits in the gap.
const GAP_DEGREES = 90
const SWEEP_DEGREES = 360 - GAP_DEGREES
const START_DEGREES = 180 + GAP_DEGREES / 2

function ringPoint(radius: number, fraction: number): { x: number; y: number } {
  const degrees = START_DEGREES + Math.max(0, Math.min(1, fraction)) * SWEEP_DEGREES
  const radians = (degrees * Math.PI) / 180
  return { x: CENTER + radius * Math.sin(radians), y: CENTER - radius * Math.cos(radians) }
}

function ringArc(to: number): string {
  if (!(to > 0)) {
    return ''
  }
  const a = ringPoint(RADIUS, 0)
  const b = ringPoint(RADIUS, to)
  const largeArc = to * SWEEP_DEGREES > 180 ? 1 : 0
  return `M ${a.x} ${a.y} A ${RADIUS} ${RADIUS} 0 ${largeArc} 1 ${b.x} ${b.y}`
}

/** One provider's chosen window as an arc gauge colored by pace, with the even-pace tick. */
export const UsageRing = React.forwardRef<
  HTMLButtonElement,
  {
    reading: UsageIndicatorReading
    state: Pick<UsageIndicatorState, 'display' | 'thresholds' | 'now'>
  } & React.ButtonHTMLAttributes<HTMLButtonElement>
>(function UsageRing({ reading, state, className, ...buttonProps }, ref) {
  const t = useTranslate()
  const { window } = reading
  const shown = getDisplayedUsagePercentage(window.usedPercent, state.display)
  const band = usageWindowPaceBand(window, state.now, state.thresholds)
  const marker = usagePaceMarkerPercent(window, state.now, state.display)
  const tickInner = marker === null ? null : ringPoint(RADIUS - STROKE / 2 - 1, marker / 100)
  const tickOuter = marker === null ? null : ringPoint(RADIUS + STROKE / 2, marker / 100)
  const vars = {
    provider: getProviderDisplayName(reading.provider),
    window: usageWindowLengthLabel(window),
    percent: shown,
    resets: usageResetLabel(window, state.now)
  }
  const label =
    state.display === 'remaining'
      ? t(
          'usageIndicators.ring.labelRemaining',
          '{{provider}} {{window}} usage: {{percent}}% left, resets in {{resets}}. Show usage',
          vars
        )
      : t(
          'usageIndicators.ring.label',
          '{{provider}} {{window}} usage: {{percent}}% used, resets in {{resets}}. Show usage',
          vars
        )
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      data-usage-ring={reading.provider}
      className={cn(
        'relative shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'hover:opacity-80 data-[state=open]:opacity-80',
        className
      )}
      style={{ width: USAGE_RING_SIZE, height: USAGE_RING_SIZE + 4 }}
      {...buttonProps}
    >
      <svg
        width={USAGE_RING_SIZE}
        height={USAGE_RING_SIZE}
        className="absolute left-0 top-0"
        aria-hidden
      >
        <path
          d={ringArc(1)}
          className="stroke-muted-foreground/20"
          strokeWidth={STROKE}
          strokeLinecap="round"
          fill="none"
        />
        {shown > 0 ? (
          <path
            d={ringArc(shown / 100)}
            className={cn('stroke-current', USAGE_PACE_BAND_TEXT_CLASS[band])}
            strokeWidth={STROKE}
            strokeLinecap="round"
            fill="none"
          />
        ) : null}
        {tickInner && tickOuter ? (
          <line
            x1={tickInner.x}
            y1={tickInner.y}
            x2={tickOuter.x}
            y2={tickOuter.y}
            className="stroke-muted-foreground"
            strokeWidth={1.25}
            strokeLinecap="round"
          />
        ) : null}
      </svg>
      <span
        className="pointer-events-none absolute inset-x-0 flex flex-col items-center"
        style={{ top: 8 }}
        aria-hidden
      >
        <ProviderIcon provider={reading.provider} size={11} />
        <span className="mt-px text-[7.5px] leading-[9px] text-muted-foreground tabular-nums">
          {usageResetLabel(window, state.now, true)}
        </span>
      </span>
      <span
        className="pointer-events-none absolute inset-x-0 text-center text-[9px] font-semibold leading-[11px] text-foreground tabular-nums"
        style={{ top: USAGE_RING_SIZE - STROKE / 2 - 6 }}
        aria-hidden
      >
        {shown}
      </span>
    </button>
  )
})
