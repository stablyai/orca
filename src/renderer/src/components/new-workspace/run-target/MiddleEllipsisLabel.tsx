// A one-line label that loses its middle, not its end, when it doesn't fit.
import React from 'react'
import { useMiddleEllipsis } from '@/lib/use-middle-ellipsis'

export function MiddleEllipsisLabel({ text }: { text: string }): React.JSX.Element {
  const { ref, shown } = useMiddleEllipsis<HTMLSpanElement>(text)
  // Plain end truncation stays as the fallback until it is measured.
  return (
    <span ref={ref} className="block min-w-0 flex-1 truncate whitespace-pre">
      {shown}
    </span>
  )
}
