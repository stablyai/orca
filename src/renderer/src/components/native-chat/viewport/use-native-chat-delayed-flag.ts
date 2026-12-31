import { useEffect, useState } from 'react'

/** `on`, once it has stayed on for `delayMs`; off once it has stayed off for `lingerMs`. A new `key` starts over. */
export function useNativeChatDelayedFlag(
  on: boolean,
  delayMs: number,
  { lingerMs = 0, key = '' }: { lingerMs?: number; key?: string } = {}
): boolean {
  const [shownKey, setShownKey] = useState<string | null>(null)
  const shown = shownKey === key
  // Else a chat swapped out while on would still count as shown on return.
  useEffect(() => () => setShownKey(null), [key])
  useEffect(() => {
    if (on === shown) {
      return
    }
    // A timer here could be cancelled by the next run, which would then skip its delay.
    if (!on && lingerMs === 0) {
      setShownKey(null)
      return
    }
    const timer = setTimeout(() => setShownKey(on ? key : null), on ? delayMs : lingerMs)
    return () => clearTimeout(timer)
  }, [delayMs, key, lingerMs, on, shown])
  return shown && (on || lingerMs > 0)
}
