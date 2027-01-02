import { useRef, useState, type KeyboardEvent } from 'react'

const NAVIGATION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End'])
// Why: cmdk highlights its first row whenever its value is empty; a value no row has keeps it clear.
const NO_HIGHLIGHT = '\u0000none'

export const movesHighlight = (event: Pick<KeyboardEvent, 'key' | 'ctrlKey'>): boolean =>
  NAVIGATION_KEYS.has(event.key) || (event.ctrlKey && 'jknp'.includes(event.key))

/**
 * One source for the lit row, which Enter and the setup card also use: where the user moved to,
 * else `start`, else a search's first result. A result that arrives later never takes it.
 */
export function usePickerHighlight(
  keys: readonly string[],
  start: string | undefined,
  query: string,
  /** Rows `before` leaves out, as they set nothing. */
  passes: (key: string) => boolean
) {
  const [moved, setMoved] = useState<string>()
  const [before, setBefore] = useState<string>()
  const [heldQuery, setHeldQuery] = useState(query)
  const [heldFirst, setHeldFirst] = useState('')
  const [nudged, setNudged] = useState(false)
  // Why the flag: controlled cmdk reports its own first-row picks through the same callback.
  const navigating = useRef(false)
  const first = keys[0] ?? ''
  if (heldQuery !== query) {
    setHeldQuery(query)
    setHeldFirst(first)
    setMoved(undefined)
  } else if (heldFirst !== first && !keys.includes(heldFirst)) {
    setHeldFirst(first)
  }
  const fallback = query ? heldFirst : start
  const lit = moved !== undefined && keys.includes(moved) ? moved : fallback
  const shown = lit && keys.includes(lit) ? lit : undefined
  const move = (next: string | undefined): void => {
    if (shown !== undefined && next !== shown && !passes(shown)) {
      setBefore(shown)
    }
    setMoved(next)
  }
  return {
    lit: shown,
    /** The last other row lit that sets something. */
    before,
    move,
    command: {
      // cmdk trims this but rereads it only when it changes, so a space puts its own pick back.
      value: `${shown ?? NO_HIGHLIGHT}${nudged ? ' ' : ''}`,
      onValueChange: (next: string) => {
        if (navigating.current) {
          move(next)
        } else if (next !== shown) {
          setNudged((value) => !value)
        }
      },
      onPointerMoveCapture: () => {
        navigating.current = true
      },
      onPointerMove: () => {
        navigating.current = false
      },
      onKeyDownCapture: (event: KeyboardEvent) => {
        navigating.current = movesHighlight(event)
      }
    },
    /** Call once a key has bubbled past the list. */
    endKey: () => {
      navigating.current = false
    }
  }
}
