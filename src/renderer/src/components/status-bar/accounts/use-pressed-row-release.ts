import { useRef, type PointerEvent } from 'react'

/** For a list whose rows move as readings arrive: a press on one row must not pick the row it ends on. */
export function usePressedRowRelease() {
  const pressedInList = useRef(false)
  return {
    onPointerDownCapture: () => {
      pressedInList.current = true
    },
    onPointerUpCapture: (event: PointerEvent) => {
      // Menu items pick on a release that began elsewhere; the browser's own click needs one row for both.
      if (pressedInList.current) {
        event.preventDefault()
      }
      pressedInList.current = false
    }
  }
}
