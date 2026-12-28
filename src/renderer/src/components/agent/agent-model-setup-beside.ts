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

/** Lets the pointer cross other rows on its way straight to the setup; anything else switches immediately. */
export function usePointerHeadedToSetup(
  setup: RefObject<HTMLDivElement | null>,
  anchor: RefObject<HTMLDivElement | null>
) {
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  const prev = useRef<{ x: number; y: number } | null>(null)
  const stop = (): void => {
    clearTimeout(settle.current)
    prev.current = null
  }
  useEffect(() => () => clearTimeout(settle.current), [])
  return {
    stop,
    headed: (event: ReactPointerEvent): boolean => {
      clearTimeout(settle.current)
      const last = prev.current
      const x = event.clientX
      const y = event.clientY
      prev.current = { x, y }
      const content = setup.current?.closest<HTMLElement>('[data-side]')
      const side = content?.getAttribute('data-side')
      const card = setup.current?.closest<HTMLElement>('[data-agent-model-setup-card]') ?? content
      const row = event.target instanceof Element ? event.target.closest('[cmdk-item]') : null
      if (!card || !side || !row || row === anchor.current || !last) {
        return false
      }
      const dx = x - last.x
      const dy = y - last.y
      const toward = side === 'left' ? -dx : dx
      if (toward <= 1 || toward <= Math.abs(dy) * 0.5) {
        return false
      }
      const rect = card.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0 || getComputedStyle(card).opacity === '0') {
        return false
      }
      const edgeX = side === 'left' ? rect.right : rect.left
      const steps = (edgeX - last.x) / dx
      if (steps <= 0) {
        return false
      }
      const hitY = last.y + dy * steps
      if (hitY < rect.top - 12 || hitY > rect.bottom + 12) {
        return false
      }
      settle.current = setTimeout(() => {
        prev.current = null
        row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
      }, 80)
      return true
    }
  }
}
