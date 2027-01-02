import { useCallback, useState } from 'react'

function readChoice(storageKey: string): string | null {
  try {
    return window.sessionStorage.getItem(storageKey)
  } catch {
    return null
  }
}

/** The host a status bar popover last showed in this window (survives a reload, not other
 *  windows); null until the user picks one, so the popover follows the focused host. */
export function useWindowHostChoice(storageKey: string): [string | null, (hostId: string) => void] {
  const [choice, setChoice] = useState(() => readChoice(storageKey))
  const choose = useCallback(
    (hostId: string) => {
      setChoice(hostId)
      try {
        window.sessionStorage.setItem(storageKey, hostId)
      } catch {
        // Storage can be blocked; the choice still holds while the window lives.
      }
    },
    [storageKey]
  )
  return [choice, choose]
}
