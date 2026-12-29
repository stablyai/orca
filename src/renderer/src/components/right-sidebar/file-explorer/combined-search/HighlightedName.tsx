import React, { useMemo } from 'react'
import { splitFileNameFilterTokens } from '../../../../../../shared/file-listing/file-name-filter-tokens'
import { getNameMatchRanges } from './name-match-results'

// Only rendered rows compute highlights, so Show all never pays for rows scrolled out of view.
export function HighlightedName({
  name,
  query
}: {
  name: string
  query: string
}): React.JSX.Element {
  const ranges = useMemo(
    () => getNameMatchRanges(name, splitFileNameFilterTokens(query)),
    [name, query]
  )
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) {
      parts.push(name.slice(cursor, start))
    }
    parts.push(
      <mark key={start} className="rounded-[2px] bg-annotation-highlight/30 px-0 text-foreground">
        {name.slice(start, end)}
      </mark>
    )
    cursor = end
  }
  if (cursor < name.length) {
    parts.push(name.slice(cursor))
  }
  return <>{parts}</>
}
