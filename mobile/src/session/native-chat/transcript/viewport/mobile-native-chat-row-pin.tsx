import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode
} from 'react'
import { FIRST_ROWS, resolveMobileNativeChatWindow } from './mobile-native-chat-windowing'

type Dismiss = (value: false) => void
type Pin = (key: string, dismiss: Dismiss) => () => void
const RowPin = createContext<((dismiss: Dismiss) => () => void) | null>(null)

export function PinnableRow({
  rowKey,
  pin,
  children
}: {
  rowKey: string
  pin: Pin
  children: ReactNode
}): React.JSX.Element {
  const hold = useCallback((dismiss: Dismiss) => pin(rowKey, dismiss), [pin, rowKey])
  return <RowPin.Provider value={hold}>{children}</RowPin.Provider>
}

export function useMobileNativeChatRowPin(active: boolean, dismiss: Dismiss): void {
  const hold = useContext(RowPin)
  useLayoutEffect(() => (active ? hold?.(dismiss) : undefined), [active, hold, dismiss])
}

// A top-layer dialog still belongs to its row. Keep a bounded window around it until it closes.
export function usePinnedWindow(...params: Parameters<typeof resolveMobileNativeChatWindow>) {
  const [pinned, setPinned] = useState<{ key: string; dismiss: Dismiss } | null>(null)
  const pin = useCallback((key: string, dismiss: Dismiss) => {
    const entry = { key, dismiss }
    setPinned(entry)
    return () => setPinned((current) => (current === entry ? null : current))
  }, [])
  const [count, , , indexOf, , jump] = params
  const navigating = jump !== undefined && indexOf.has(jump)
  useLayoutEffect(() => {
    if (navigating) {
      pinned?.dismiss(false)
    }
  }, [navigating, pinned])
  const at = !pinned || navigating ? undefined : indexOf.get(pinned.key)
  const range = resolveMobileNativeChatWindow(...params)
  if (at === undefined || (at >= range.first && at < range.last)) {
    return { ...range, pin, paused: at !== undefined }
  }
  const first = Math.max(0, at - FIRST_ROWS + 1)
  return { first, last: Math.min(count, first + FIRST_ROWS), pin, paused: true }
}
