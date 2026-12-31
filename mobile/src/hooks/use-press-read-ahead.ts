import { useCallback, useEffect, useRef } from 'react'

// A press in a list is already told 20 ms after the finger lands, so this reads at 50 ms.
const STAYS_MS = 30

/** Press handlers that call `read` once the finger has stayed on a row, so a scroll reads nothing. */
export function usePressReadAhead(read: (() => void) | undefined) {
  const frame = useRef<number | null>(null)
  const latest = useRef(read)
  useEffect(() => {
    latest.current = read
  })
  const onPressOut = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current)
      frame.current = null
    }
  }, [])
  const onPressIn = useCallback(() => {
    onPressOut()
    const startedAt = performance.now()
    // Frames, not a timer: Chromium holds timers back up to 100 ms after a touch.
    const wait = () => {
      if (performance.now() - startedAt < STAYS_MS) {
        frame.current = requestAnimationFrame(wait)
      } else {
        frame.current = null
        latest.current?.()
      }
    }
    frame.current = requestAnimationFrame(wait)
  }, [onPressOut])
  useEffect(() => onPressOut, [onPressOut])
  return { onPressIn, onPressOut }
}
