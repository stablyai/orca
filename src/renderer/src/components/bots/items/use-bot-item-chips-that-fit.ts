import { useLayoutEffect, useState } from 'react'
import type { BotItemLinkRow } from '../../../../../shared/bots/bot-item-link-rows'

/** How many chips, from the first, sit wholly inside the list's box; null until measured. Read on mount
 *  and when the list or a chip changes size, never on scroll; a clipped chip has nothing to read later
 *  but its own box. */
export function useChipsThatFit(
  list: React.RefObject<HTMLUListElement | null>,
  rows: readonly BotItemLinkRow[]
): number | null {
  const count = rows.length
  // A new set of chips is new elements to watch; a chip that only changes its text keeps its element.
  const keys = rows.map((row) => row.key).join('\n')
  // A count measured for other chips, or in a collapsed list, says nothing about these.
  const [fit, setFit] = useState<{ keys: string; shown: number } | null>(null)
  useLayoutEffect(() => {
    const root = list.current
    if (!root) {
      return
    }
    const measure = (): void => {
      const height = root.clientHeight
      if (height === 0) {
        setFit(null)
        return
      }
      const chips = Array.from(root.children).filter(
        (chip): chip is HTMLElement => chip instanceof HTMLElement
      )
      const firstClipped = chips.findIndex(
        (chip) => chip.offsetTop + chip.offsetHeight > height + 0.5
      )
      const shown = firstClipped === -1 ? chips.length : firstClipped
      setFit((fit) => (fit?.keys === keys && fit.shown === shown ? fit : { keys, shown }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    for (const chip of Array.from(root.children)) {
      observer.observe(chip)
    }
    return () => observer.disconnect()
  }, [list, keys])
  return fit?.keys === keys ? Math.min(fit.shown, count) : null
}
