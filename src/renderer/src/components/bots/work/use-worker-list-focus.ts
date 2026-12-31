// The row a key press or Back leaves goes from the page, and with it the focus. Without focus in the
// panel, typing would land in the parent chat.
import { useLayoutEffect, useRef, type RefObject } from 'react'

type FocusTarget = { dispatchId: string; on: 'row' | 'pin' }

const CONTROL = { row: 'button:enabled', pin: '[data-worker-pin]' }

/** Focuses the asked worker's control once the list has drawn it, else the first row's. */
export function useWorkerListFocus(list: RefObject<HTMLElement | null>): {
  ask: (target: FocusTarget) => void
} {
  const asked = useRef<FocusTarget | null>(null)
  useLayoutEffect(() => {
    const target = asked.current
    if (!target || !list.current) {
      return
    }
    asked.current = null
    const rows = [...list.current.querySelectorAll<HTMLElement>('[data-worker-row]')]
    // An unpinned worker too old for the list, or one the search hides, has no row.
    const row = rows.find((each) => each.dataset.workerRow === target.dispatchId) ?? rows[0]
    const control = row?.querySelector<HTMLElement>(CONTROL[target.on]) ?? list.current
    control.focus()
  })
  return {
    ask: (target) => {
      asked.current = target
    }
  }
}
