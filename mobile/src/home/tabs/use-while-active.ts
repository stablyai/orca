import { useState } from 'react'

/** `value` while `active`; hidden, the last shown one, so a hidden tab's list stays idle. */
export function useWhileActive<T>(value: T, active: boolean): T {
  const [kept, setKept] = useState(value)
  if (active && kept !== value) {
    setKept(value)
  }
  return active ? value : kept
}
