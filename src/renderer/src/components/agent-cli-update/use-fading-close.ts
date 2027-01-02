import { useCallback, useEffect, useRef, useState } from 'react'

const EXIT_MS = 150

/** Closes after the exit animation, or at once with reduced motion. `onClosed` must be stable. */
export function useFadingClose<T>(
  onClosed: (shown: T) => void,
  prefersReducedMotion: boolean
): { exiting: boolean; close: (shown: T) => void } {
  const [exiting, setExiting] = useState(false)
  const exitTimer = useRef<number | null>(null)
  const close = useCallback(
    (shown: T): void => {
      const finish = (): void => {
        exitTimer.current = null
        onClosed(shown)
        setExiting(false)
      }
      if (prefersReducedMotion) {
        finish()
        return
      }
      if (exitTimer.current === null) {
        setExiting(true)
        exitTimer.current = window.setTimeout(finish, EXIT_MS)
      }
    },
    [prefersReducedMotion, onClosed]
  )
  useEffect(
    () => () => {
      if (exitTimer.current !== null) {
        window.clearTimeout(exitTimer.current)
      }
    },
    []
  )
  return { exiting, close }
}
