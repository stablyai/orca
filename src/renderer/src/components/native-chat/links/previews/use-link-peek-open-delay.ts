import { useEffect, useRef } from 'react'

const OPEN_DELAY_MS = 350

/** Opens the card once the pointer or focus has rested on the link, loading it from the start. */
export function useLinkPeekOpenDelay(
  prefetch: () => () => void,
  open: () => void
): { schedule: () => void; cancel: () => void } {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelPrefetch = useRef<(() => void) | undefined>(undefined)
  const cancel = (): void => {
    clearTimeout(timer.current)
    cancelPrefetch.current?.()
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      cancelPrefetch.current?.()
    },
    []
  )
  const schedule = (): void => {
    cancel()
    cancelPrefetch.current = prefetch()
    timer.current = setTimeout(open, OPEN_DELAY_MS)
  }
  return { schedule, cancel }
}
