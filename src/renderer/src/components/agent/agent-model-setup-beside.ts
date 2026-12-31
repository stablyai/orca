import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'

// Wide enough for the setup beside the list whichever side it lands on.
const BESIDE = '(min-width: 860px)'
const subscribeToWidth = (notify: () => void): (() => void) => {
  const width = window.matchMedia(BESIDE)
  width.addEventListener('change', notify)
  return () => width.removeEventListener('change', notify)
}
const fitsBeside = (): boolean => window.matchMedia(BESIDE).matches

export const useSetupFitsBeside = (): boolean => useSyncExternalStore(subscribeToWidth, fitsBeside)

/** Lets the pointer cross other rows on its way to the setup; resting on one switches to it. */
export function usePointerHeadedToSetup(
  setup: RefObject<HTMLDivElement | null>,
  anchor: RefObject<HTMLDivElement | null>
) {
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  const left = useRef<{ x: number; y: number } | null>(null)
  const stop = (): void => {
    clearTimeout(settle.current)
    left.current = null
  }
  useEffect(() => () => clearTimeout(settle.current), [])
  return {
    stop,
    headed: (event: ReactPointerEvent): boolean => {
      clearTimeout(settle.current)
      const { clientX: x, clientY: y } = event
      const row = event.target instanceof Element ? event.target.closest('[cmdk-item]') : null
      if (row && row === anchor.current) {
        left.current = { x, y }
        return false
      }
      const from = left.current
      const card = setup.current?.closest<HTMLElement>('[data-agent-model-setup-card]')
      const rect = card?.getBoundingClientRect()
      if (!row || !from || !rect?.width || (card && getComputedStyle(card).opacity === '0')) {
        return false
      }
      // Inside the triangle from where it left the row to the card's near corners.
      const edge = rect.left > from.x ? rect.left : rect.right
      const along = (x - from.x) / (edge - from.x)
      if (
        along <= 0 ||
        along > 1 ||
        y < from.y + along * (rect.top - 12 - from.y) ||
        y > from.y + along * (rect.bottom + 12 - from.y)
      ) {
        left.current = null
        return false
      }
      settle.current = setTimeout(() => {
        left.current = null
        row.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y })
        )
      }, 80)
      return true
    }
  }
}
