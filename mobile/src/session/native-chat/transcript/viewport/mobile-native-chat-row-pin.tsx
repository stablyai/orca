import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode
} from 'react'
import { FIRST_ROWS, resolveMobileNativeChatWindow } from './mobile-native-chat-windowing'

type Pin = (key: string) => () => void
const RowPin = createContext<(() => () => void) | null>(null)

export function PinnableRow({
  rowKey,
  pin,
  children
}: {
  rowKey: string
  pin: Pin
  children: ReactNode
}): React.JSX.Element {
  const hold = useCallback(() => pin(rowKey), [pin, rowKey])
  return <RowPin.Provider value={hold}>{children}</RowPin.Provider>
}

export function useMobileNativeChatRowPin(active: boolean): void {
  const hold = useContext(RowPin)
  useLayoutEffect(() => (active ? hold?.() : undefined), [active, hold])
}

// A top-layer dialog still belongs to its row. Keep a bounded window around it until it closes.
export function usePinnedWindow(...params: Parameters<typeof resolveMobileNativeChatWindow>) {
  const [pinned, setPinned] = useState<string | null>(null)
  const pin = useCallback((key: string) => {
    setPinned(key)
    return () => setPinned((current) => (current === key ? null : current))
  }, [])
  const [count, , , indexOf] = params
  const at = pinned === null ? undefined : indexOf.get(pinned)
  const range = resolveMobileNativeChatWindow(...params)
  if (at === undefined || (at >= range.first && at < range.last)) {
    return { ...range, pin, paused: at !== undefined }
  }
  const first = Math.max(0, at - FIRST_ROWS + 1)
  return { first, last: Math.min(count, first + FIRST_ROWS), pin, paused: true }
}
