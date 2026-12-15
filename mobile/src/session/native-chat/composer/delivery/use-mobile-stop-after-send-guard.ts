import { useLayoutEffect, useRef } from 'react'

// Stop takes Send's spot once a send lands, so a double tap on Send would cancel the turn it started.
const STOP_AFTER_SEND_MS = 1000

/** Drops Stop presses that come right after this composer's own send settles. */
export function useMobileStopAfterSendGuard(
  sending: boolean
): (onStop: (() => void) | undefined) => (() => void) | undefined {
  const settledAt = useRef(-Infinity)
  const wasSending = useRef(sending)
  // Before paint, so the Stop that replaces Send is never pressable unguarded.
  useLayoutEffect(() => {
    if (wasSending.current && !sending) {
      settledAt.current = performance.now()
    }
    wasSending.current = sending
  }, [sending])
  return (onStop) =>
    onStop &&
    (() => {
      if (performance.now() - settledAt.current >= STOP_AFTER_SEND_MS) {
        onStop()
      }
    })
}
