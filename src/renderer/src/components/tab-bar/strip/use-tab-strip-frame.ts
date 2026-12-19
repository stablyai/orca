import { useCallback, useRef } from 'react'

// Frames can stall indefinitely while hidden. Each effect owns just its latest follow-up.
export function useTabStripFrame(): (callback: () => void) => () => void {
  const frame = useRef<number | null>(null)
  const cancel = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current)
      frame.current = null
    }
  }, [])
  return useCallback(
    (callback) => {
      cancel()
      frame.current = requestAnimationFrame(() => {
        frame.current = null
        callback()
      })
      return cancel
    },
    [cancel]
  )
}
