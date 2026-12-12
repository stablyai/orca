import React from 'react'

// The usage popover's one open tooltip (a note, a cut-off label or a mode segment).
let current: { id: symbol; close: () => void } | null = null

/**
 * Keeps one usage tooltip open at a time: when this one opens, the previous one (even a pinned
 * note) closes. Why: two overlap in a narrow popover.
 */
export function useExclusiveUsageTooltip(open: boolean, close: () => void): void {
  const [id] = React.useState(() => Symbol('usage-tooltip'))
  const closeRef = React.useRef(close)
  React.useEffect(() => {
    closeRef.current = close
  })
  React.useEffect(() => {
    if (!open) {
      return
    }
    if (current && current.id !== id) {
      current.close()
    }
    current = { id, close: () => closeRef.current() }
    return () => {
      if (current?.id === id) {
        current = null
      }
    }
  }, [open, id])
}
