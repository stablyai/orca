import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { UsageTrendReset } from '../../../../../shared/agent-usage/display/usage-trend'

/** The hovered marker and where it sits inside the chart container, in CSS pixels. */
export type UsageTrendResetHover = { index: number; x: number; y: number; width: number }

/** A small marker where each account's usage drops at a reset; hovering one reports it. */
export function UsageTrendResetMarkers({
  resets,
  xOf,
  yOf,
  fillClassOf,
  hovered,
  onHover
}: {
  resets: readonly UsageTrendReset[]
  xOf: (tMs: number) => number
  yOf: (value: number) => number
  fillClassOf: (accountId: string) => string
  hovered: UsageTrendResetHover | null
  onHover: (hover: UsageTrendResetHover | null) => void
}): React.JSX.Element {
  return (
    <>
      {resets.map((reset, idx) => {
        const cx = xOf(reset.tMs)
        const cy = yOf(reset.value)
        return (
          <g
            key={`${reset.accountId}:${reset.tMs}`}
            data-usage-trend-reset={reset.accountId}
            onMouseEnter={(e) => {
              const box = e.currentTarget.ownerSVGElement?.parentElement?.getBoundingClientRect()
              const dot = e.currentTarget.lastElementChild?.getBoundingClientRect()
              if (box && dot) {
                const x = dot.left + dot.width / 2 - box.left
                onHover({ index: idx, x, y: dot.top - box.top, width: box.width })
              }
            }}
            onMouseLeave={() => onHover(null)}
          >
            <circle cx={cx} cy={cy} r={7} className="fill-transparent" />
            <circle
              cx={cx}
              cy={cy}
              r={hovered?.index === idx ? 3.5 : 2.5}
              strokeWidth={1.25}
              className={`${fillClassOf(reset.accountId)} stroke-popover`}
            />
          </g>
        )
      })}
    </>
  )
}

/** "<account> reset <day time>", anchored just above the hovered marker. */
export function UsageTrendResetTooltip({
  reset,
  time,
  hover
}: {
  reset: UsageTrendReset
  time: string
  hover: UsageTrendResetHover
}): React.JSX.Element {
  const t = useTranslate()
  // Why: near an edge the tooltip grows inward so it stays inside the chart.
  const shiftX =
    hover.x > hover.width * 0.7
      ? 'calc(-100% + 12px)'
      : hover.x < hover.width * 0.3
        ? '-12px'
        : '-50%'
  return (
    <div
      className="pointer-events-none absolute z-20 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1.5 text-[11px] text-popover-foreground shadow-md"
      style={{ left: hover.x, top: hover.y - 6, transform: `translate(${shiftX}, -100%)` }}
    >
      {t('auto.components.status.bar.UsageDetails.resetMarker', '{{account}} reset {{time}}', {
        account: reset.label,
        time
      })}
    </div>
  )
}
