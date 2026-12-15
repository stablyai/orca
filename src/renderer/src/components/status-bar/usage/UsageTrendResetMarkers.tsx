import React from 'react'
import type { UsageTrendReset } from '../../../../../shared/agent-usage/display/usage-trend'

/** A small marker where each account's usage drops at a reset; hovering one reports it. */
export function UsageTrendResetMarkers({
  resets,
  xOf,
  yOf,
  fillClassOf,
  hoveredIndex,
  onHover
}: {
  resets: readonly UsageTrendReset[]
  xOf: (tMs: number) => number
  yOf: (value: number) => number
  fillClassOf: (accountId: string) => string
  hoveredIndex: number | null
  onHover: (index: number | null) => void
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
            onMouseEnter={() => onHover(idx)}
            onMouseLeave={() => onHover(null)}
          >
            <circle cx={cx} cy={cy} r={7} className="fill-transparent" />
            <circle
              cx={cx}
              cy={cy}
              r={hoveredIndex === idx ? 3.5 : 2.5}
              strokeWidth={1.25}
              className={`${fillClassOf(reset.accountId)} stroke-popover`}
            />
          </g>
        )
      })}
    </>
  )
}
