import { useEffect, useRef, useState } from 'react'
import type { GestureResponderEvent } from 'react-native'

// A press in a list is already told 20 ms after the finger lands, so this reads at 50 ms.
const STAYS_MS = 30
const MOVES_PX = 8

// A mouse or key press has no touches.
const touchOf = ({ nativeEvent }: GestureResponderEvent) =>
  ('touches' in nativeEvent && nativeEvent.touches[0]) || nativeEvent

/** Press handlers that call `read` once the finger has stayed on a row, so a scroll or swipe reads nothing. */
export function usePressReadAhead(read: (() => void) | undefined) {
  const latest = useRef(read)
  useEffect(() => {
    latest.current = read
  })
  const [handlers] = useState(() => {
    let frame: number | null = null
    let landed: { pageX: number; pageY: number } | null = null
    const onPressOut = () => {
      if (frame !== null) {
        cancelAnimationFrame(frame)
        frame = null
      }
    }
    return {
      onPressIn: (event: GestureResponderEvent) => {
        onPressOut()
        landed = touchOf(event)
        const startedAt = performance.now()
        // Frames, not a timer: Chromium holds timers back up to 100 ms after a touch.
        const wait = () => {
          if (performance.now() - startedAt < STAYS_MS) {
            frame = requestAnimationFrame(wait)
          } else {
            frame = null
            latest.current?.()
          }
        }
        frame = requestAnimationFrame(wait)
      },
      onTouchMove: (event: GestureResponderEvent) => {
        const { pageX, pageY } = touchOf(event)
        if (landed && Math.hypot(pageX - landed.pageX, pageY - landed.pageY) > MOVES_PX) {
          onPressOut()
        }
      },
      onPressOut
    }
  })
  useEffect(() => handlers.onPressOut, [handlers])
  return handlers
}
