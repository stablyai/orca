import { useEffect, useRef } from 'react'
import { pressWithoutClick } from '../../platform/repeat-tap.web'
import type { useTapAfterFlick as Native } from './use-tap-after-flick'

// A tap's click comes right behind the finger's lift; by now Chrome has dropped it.
const CLICK_OVERDUE_MS = 60
const SAME_TAP_MS = 500
const TAP_DRIFT_PX = 10

/** For half a second after a flick Chrome gives a tap no click, so the finger's lift stands in for it. */
export const useTapAfterFlick: typeof Native = (onPress, disabled) => {
  const overdue = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pressedAt = useRef(-Infinity)
  const down = useRef<{ x: number; y: number } | null>(null)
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
    onPointerDown: ({ nativeEvent }) => {
      down.current = { x: nativeEvent.clientX, y: nativeEvent.clientY }
    },
    onPointerUp: ({ nativeEvent }) => {
      const from = down.current
      down.current = null
      // A drag that began on the button ends on it too.
      const drifted =
        !from ||
        Math.hypot(nativeEvent.clientX - from.x, nativeEvent.clientY - from.y) > TAP_DRIFT_PX
      const finish = pressWithoutClick()
      if (!disabled && !drifted && finish && nativeEvent.pointerType === 'touch') {
        clearTimeout(overdue.current)
        overdue.current = setTimeout(() => finish(press), CLICK_OVERDUE_MS)
      }
    }
  }
}
