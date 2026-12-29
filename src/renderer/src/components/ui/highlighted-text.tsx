import React from 'react'
import type { MatchRange } from '../../../../shared/palette-match/normalized-text'

/** Emphasizes the parts of a text that matched a search. */
export function HighlightedText({
  text,
  matchRanges,
  highlightClassName = 'font-semibold text-foreground'
}: {
  text: string
  matchRanges?: readonly MatchRange[] | null
  highlightClassName?: string
}): React.JSX.Element {
  const ranges = (matchRanges ?? []).filter(
    (range) => range.start < range.end && range.start < text.length
  )
  if (ranges.length === 0) {
    return <>{text}</>
  }
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (const range of ranges) {
    const start = Math.max(cursor, range.start)
    const end = Math.min(text.length, Math.max(start, range.end))
    if (start > cursor) {
      parts.push(text.slice(cursor, start))
    }
    if (end > start) {
      parts.push(
        <span className={highlightClassName} key={`${start}-${end}`}>
          {text.slice(start, end)}
        </span>
      )
      cursor = end
    }
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor))
  }
  return <>{parts}</>
}
