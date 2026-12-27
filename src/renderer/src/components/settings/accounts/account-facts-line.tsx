import { useCallback, useRef, useState } from 'react'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { AccountTextTooltip } from './account-cut-text'

/** Whether a line or one of its parts ends in "…". */
export function useCutLine(): [boolean, (line: HTMLElement | null) => void] {
  const [cut, setCut] = useState(false)
  const stop = useRef<(() => void) | null>(null)
  const measure = useCallback((line: HTMLElement | null) => {
    stop.current?.()
    stop.current = null
    if (line) {
      const read = (): void =>
        setCut([line, ...line.children].some((part) => part.scrollWidth > part.clientWidth))
      read()
      stop.current = observeElementResize(line, read)
    }
  }, [])
  return [cut, measure]
}

/** An account's facts on one line. Each gives way to the others, so the plan at the end stays in view. */
export function AccountFactsLine({
  facts,
  hover,
  measure
}: {
  facts: readonly string[]
  hover: string | null
  measure: (line: HTMLElement | null) => void
}): React.JSX.Element {
  return (
    <AccountTextTooltip text={hover}>
      <span
        ref={measure}
        className="flex min-w-0 max-w-full text-xs text-muted-foreground @max-[460px]:col-span-full @max-[460px]:-mt-1 @max-[460px]:mb-1"
      >
        {facts.map((fact, index) => (
          <span
            key={fact}
            className="min-w-0 truncate whitespace-pre last:not-first:max-w-1/2 last:not-first:shrink-0"
          >
            {index > 0 ? ` | ${fact}` : fact}
          </span>
        ))}
      </span>
    </AccountTextTooltip>
  )
}
