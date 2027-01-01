import { useEffect, useRef } from 'react'
import type { useTapAfterFlick as Native } from './use-tap-after-flick'

// A tap's click comes right behind the finger's lift; by now Chrome has dropped it.
const CLICK_OVERDUE_MS = 60
const SAME_TAP_MS = 500

/** For half a second after a sideways flick Chrome gives a tap no click, so the finger's lift stands in for it. */
export const useTapAfterFlick: typeof Native = (onPress, disabled) => {
  const overdue = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pressedAt = useRef(-Infinity)
  useEffect(() => () => clearTimeout(overdue.current), [disabled])
  const press = () => {
    clearTimeout(overdue.current)
    if (performance.now() - pressedAt.current > SAME_TAP_MS) {
      pressedAt.current = performance.now()
      onPress()
    }
  }
  return {
    onPress: press,
    onPointerUp: ({ nativeEvent }) => {
      if (!disabled && nativeEvent.pointerType === 'touch') {
        clearTimeout(overdue.current)
        overdue.current = setTimeout(press, CLICK_OVERDUE_MS)
      }
    }
  }
}
