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

/** Window start, "Now" and window end labels; "Now" wins when it would collide with an edge label. */
export function UsageTrendAxisLabels({
  startLabel,
  nowLabel,
  endLabel,
  left,
  nowX,
  right,
  y
}: {
  startLabel: string
  nowLabel: string
  endLabel: string
  left: number
  nowX: number
  right: number
  y: number
}): React.JSX.Element {
  const nowHalfW = axisLabelWidth(nowLabel) / 2
  const showStart = nowX - nowHalfW >= left + axisLabelWidth(startLabel) + AXIS_LABEL_GAP
  const showEnd = nowX + nowHalfW <= right - axisLabelWidth(endLabel) - AXIS_LABEL_GAP
  return (
    <>
      {showStart ? (
        <text
          x={left}
          y={y}
          textAnchor="start"
          fontSize={AXIS_FONT}
          className="fill-muted-foreground"
        >
          {startLabel}
        </text>
      ) : null}
      <text x={nowX} y={y} textAnchor="middle" fontSize={AXIS_FONT} className="fill-foreground">
        {nowLabel}
      </text>
      {showEnd ? (
        <text
          x={right}
          y={y}
          textAnchor="end"
          fontSize={AXIS_FONT}
          className="fill-muted-foreground"
        >
          {endLabel}
        </text>
      ) : null}
    </>
  )
}
