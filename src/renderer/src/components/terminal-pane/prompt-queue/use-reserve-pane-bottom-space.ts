import { useLayoutEffect, useRef } from 'react'

const DOCK_HEIGHT_PROPERTY = '--orca-pane-bottom-dock-height'

/** Reserves the dock's height at the bottom of its pane so the terminal refits above it and the
 *  agent's own input line stays visible. */
export function useReservePaneBottomSpace(): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const dock = ref.current
    const pane = dock?.parentElement
    if (!dock || !pane) {
      return
    }
    const reserve = (): void => {
      pane.style.setProperty(DOCK_HEIGHT_PROPERTY, `${dock.offsetHeight}px`)
    }
    const resizes = new ResizeObserver(reserve)
    resizes.observe(dock)
    reserve()
    return () => {
      resizes.disconnect()
      pane.style.removeProperty(DOCK_HEIGHT_PROPERTY)
    }
  }, [])
  return ref
}
