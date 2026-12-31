import { useLayoutEffect, useRef } from 'react'
import { triggerStart } from './haptics'

// Work that starts later than this was not started by the press.
const PRESS_STARTS_MS = 1_000

/** Ticks as the send a control's own press started begins. Call the result as it is pressed. */
export function useStartTick(pending: boolean): () => void {
  const pressedAt = useRef(-Infinity)
  useLayoutEffect(() => {
    if (pending && Date.now() - pressedAt.current < PRESS_STARTS_MS) {
      triggerStart()
    }
  }, [pending])
  return () => {
    pressedAt.current = Date.now()
  }
}
