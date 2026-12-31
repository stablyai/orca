import { useEffect, useState } from 'react'

/** `on`, once it has stayed on for `delayMs`; off once it has stayed off for `lingerMs`. A new `key` starts over. */
export function useNativeChatDelayedFlag(
  on: boolean,
  delayMs: number,
  { lingerMs = 0, key = '' }: { lingerMs?: number; key?: string } = {}
): boolean {
  const [shownKey, setShownKey] = useState<string | null>(null)
  const shown = shownKey === key
  // Coming back to an earlier key must not find its flag still up.
  useEffect(() => () => setShownKey(null), [key])
  useEffect(() => {
    if (on === shown) {
      return
    }
    const timer = setTimeout(() => setShownKey(on ? key : null), on ? delayMs : lingerMs)
    return () => clearTimeout(timer)
  }, [delayMs, key, lingerMs, on, shown])
  return shown && (on || lingerMs > 0)
}
