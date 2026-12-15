import type React from 'react'
import type { NameMatch } from './name-match-results'

export function HighlightedName({ match }: { match: NameMatch }): React.JSX.Element {
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (const [start, end] of match.ranges) {
    if (start > cursor) {
      parts.push(match.name.slice(cursor, start))
    }
    parts.push(
      <mark key={start} className="rounded-[2px] bg-annotation-highlight/30 px-0 text-foreground">
        {match.name.slice(start, end)}
      </mark>
    )
    cursor = end
  }
  if (cursor < match.name.length) {
    parts.push(match.name.slice(cursor))
  }
  return <>{parts}</>
}
