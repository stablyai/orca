import { useEffect, useState } from 'react'

/** `active`, once it has stayed true for `delayMs`; a new `restart` counts again from zero. */
export function useShownAfter(active: boolean, delayMs: number, restart?: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    setShown(false)
    if (!active) {
      return undefined
    }
    const timer = setTimeout(() => setShown(true), delayMs)
    return () => clearTimeout(timer)
  }, [active, delayMs, restart])
  return active && shown
}
