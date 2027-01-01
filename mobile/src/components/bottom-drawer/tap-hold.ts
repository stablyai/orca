import { createContext, useCallback, useEffect, useRef, useState } from 'react'
import { SECOND_TAP_MS } from '../motion/sheet-motion-values'

export const HoldTapsContext = createContext<() => void>(() => {})

type TapHold = {
  held: boolean
  hold: () => void
  /** Runs once no taps are held: a sheet's Modal blocks the screen under it only while mounted. */
  afterHold: (run: () => void) => void
}

/** The sheet's side of `useHoldTaps`: while `held`, its content takes no touches. */
export function useTapHold(): TapHold {
  const [held, setHeld] = useState<object | null>(null)
  const heldUntil = useRef(0)
  useEffect(() => {
    if (held === null) {
      return
    }
    const timer = setTimeout(() => setHeld(null), SECOND_TAP_MS)
    return () => clearTimeout(timer)
  }, [held])
  const hold = useCallback(() => {
    heldUntil.current = performance.now() + SECOND_TAP_MS
    setHeld({})
  }, [])
  const afterHold = useCallback((run: () => void) => {
    const left = heldUntil.current - performance.now()
    if (left > 0) {
      setTimeout(run, left)
    } else {
      run()
    }
  }, [])
  return { held: held !== null, hold, afterHold }
}
