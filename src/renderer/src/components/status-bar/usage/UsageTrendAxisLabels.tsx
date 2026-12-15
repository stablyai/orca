import React from 'react'

const AXIS_FONT = 9
const AXIS_LABEL_GAP = 4

// Why: SVG text width is unknown before paint; ~0.6em per glyph (1em for wide CJK) is enough to detect collisions.
function axisLabelWidth(label: string): number {
  let ems = 0
  for (const ch of label) {
    ems += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.6
  }
  return ems * AXIS_FONT
}

/** Local midnights strictly inside (startMs, endMs), the day ticks every trend chart shares. */
export function usageTrendDayTicks(startMs: number, endMs: number): number[] {
  const ticks: number[] = []
  const d = new Date(startMs)
  d.setHours(24, 0, 0, 0)
  while (d.getTime() < endMs) {
    ticks.push(d.getTime())
    d.setDate(d.getDate() + 1)
  }
  return ticks
}

/** Day ticks along the bottom and "Now" at the right edge; "Now" wins when a day label would collide. */
export function UsageTrendAxisLabels({
  ticks,
  nowLabel,
  left,
  right,
  plotBottom,
  y
}: {
  ticks: readonly { x: number; label: string }[]
  nowLabel: string
  left: number
  right: number
  plotBottom: number
  y: number
}): React.JSX.Element {
  const nowLeft = right - axisLabelWidth(nowLabel) - AXIS_LABEL_GAP
  return (
    <>
      {ticks.map(({ x, label }) => {
        const halfW = axisLabelWidth(label) / 2
        const showLabel = x - halfW >= left - AXIS_LABEL_GAP && x + halfW <= nowLeft
        return (
          <g key={x}>
            <line
              x1={x}
              y1={plotBottom}
              x2={x}
              y2={plotBottom + 3}
              strokeWidth={1}
              className="stroke-border"
            />
            {showLabel ? (
              <text
                x={x}
                y={y}
                textAnchor="middle"
                fontSize={AXIS_FONT}
                className="fill-muted-foreground"
              >
                {label}
              </text>
            ) : null}
          </g>
        )
      })}
      <text x={right} y={y} textAnchor="end" fontSize={AXIS_FONT} className="fill-foreground">
        {nowLabel}
      </text>
    </>
  )
}
