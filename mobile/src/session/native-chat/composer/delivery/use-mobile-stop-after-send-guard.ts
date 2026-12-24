import { useLayoutEffect, useRef } from 'react'

// Stop takes Send's spot once a send lands, so a double tap on Send would cancel the turn it started.
const STOP_AFTER_SEND_MS = 1000

/** Drops Stop presses that come right after this chat's own send settles. `scope` is the chat, since
 *  one composer serves every tab of a workspace. */
export function useMobileStopAfterSendGuard(
  sending: boolean,
  scope: string | null | undefined
): (onStop: (() => void) | undefined) => (() => void) | undefined {
  const settled = useRef<{ scope: string | null | undefined; at: number } | null>(null)
  const wasSending = useRef(sending)
  const sentFrom = useRef(scope)
  // Before paint, so the Stop that replaces Send is never pressable unguarded.
  useLayoutEffect(() => {
    if (!wasSending.current && sending) {
      sentFrom.current = scope
    } else if (wasSending.current && !sending) {
      settled.current = { scope: sentFrom.current, at: performance.now() }
    }
    wasSending.current = sending
  }, [sending, scope])
  return (onStop) =>
    onStop &&
    (() => {
      const last = settled.current
      if (!last || last.scope !== scope || performance.now() - last.at >= STOP_AFTER_SEND_MS) {
        onStop()
      }
    })
}
