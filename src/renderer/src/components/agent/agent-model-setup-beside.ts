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

/** Lets the pointer cross other rows on its way to the setup; a row it stops on still takes over. */
export function usePointerHeadedToSetup(setup: RefObject<HTMLDivElement | null>) {
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  const stop = (): void => clearTimeout(settle.current)
  useEffect(() => () => clearTimeout(settle.current), [])
  return {
    stop,
    headed: (event: ReactPointerEvent): boolean => {
      stop()
      const side = setup.current?.closest('[data-side]')?.getAttribute('data-side')
      const row = event.target instanceof Element && event.target.closest('[cmdk-item]')
      const toward = side === 'left' ? -event.movementX : event.movementX
      if (!side || !row || toward <= Math.abs(event.movementY)) {
        return false
      }
      settle.current = setTimeout(
        () => row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })),
        120
      )
      return true
    }
  }
}
