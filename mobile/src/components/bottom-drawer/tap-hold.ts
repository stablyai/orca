import { createContext, useCallback, useEffect, useState } from 'react'
import { SECOND_TAP_MS } from '../motion/sheet-motion-values'

export const HoldTapsContext = createContext<() => void>(() => {})

/** The sheet's side of `useHoldTaps`: while `held`, its content takes no touches. */
export function useTapHold(): [held: boolean, hold: () => void] {
  const [held, setHeld] = useState<object | null>(null)
  useEffect(() => {
    if (held === null) {
      return
    }
    const timer = setTimeout(() => setHeld(null), SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [held])
  const hold = useCallback(() => setHeld({}), [])
  return [held !== null, hold]
}
