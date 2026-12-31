import { useEffect, useState } from 'react'

/** `on`, once it has stayed on for `delayMs`; off again as soon as it is. */
export function useNativeChatDelayedFlag(on: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!on) {
      return
    }
    const timer = setTimeout(() => setShown(true), delayMs)
    return () => {
      clearTimeout(timer)
      setShown(false)
    }
  }, [delayMs, on])
  return on && shown
}
