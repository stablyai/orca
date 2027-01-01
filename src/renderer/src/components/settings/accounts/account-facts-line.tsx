import { useCallback, useRef, useState } from 'react'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { AccountTextTooltip } from './account-cut-text'

/** Whether a line or one of its parts ends in "…", or leaves out its end. */
export function useCutLine(): [boolean, (line: HTMLElement | null) => void] {
  const [cut, setCut] = useState(false)
  const stop = useRef<(() => void) | null>(null)
  const measure = useCallback((line: HTMLElement | null) => {
    stop.current?.()
    stop.current = null
    if (line) {
      const read = (): void =>
        setCut(
          line.scrollHeight > line.clientHeight ||
            [line, ...line.querySelectorAll('*')].some(
              (part) => part.scrollWidth > part.clientWidth
            )
        )
      read()
      stop.current = observeElementResize(line, read)
    }
  }, [])
  return [cut, measure]
}

/** An account's facts on one line, the plan always in view. Its email comes last: it is cut first,
 *  and wraps out of view where only a few letters would fit. */
export function AccountFactsLine({
  facts,
  email,
  hover,
  measure
}: {
  facts: readonly string[]
  email?: string | null
  hover: string | null
  measure: (line: HTMLElement | null) => void
}): React.JSX.Element {
  return (
    <AccountTextTooltip text={hover}>
      <span
        ref={measure}
        className="flex h-4 min-w-0 max-w-full flex-wrap overflow-hidden text-xs text-muted-foreground @max-[580px]:col-span-full @max-[580px]:justify-self-start @max-[580px]:-mt-1 @max-[580px]:mb-1"
      >
        {facts.length > 0 ? (
          <span className="flex min-w-0 max-w-full">
            {facts.map((fact, index) => (
              <span
                key={fact}
                className="min-w-0 truncate whitespace-pre last:not-first:max-w-1/2 last:not-first:shrink-0"
              >
                {index > 0 ? ` | ${fact}` : fact}
              </span>
            ))}
          </span>
        ) : null}
        {email ? (
          <span className="min-w-0 max-w-max flex-[1_1_12ch] truncate whitespace-pre">
            {facts.length > 0 ? ` | ${email}` : email}
          </span>
        ) : null}
      </span>
    </AccountTextTooltip>
  )
}
