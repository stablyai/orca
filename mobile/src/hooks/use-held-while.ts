import { useState } from 'react'

/** `value`, frozen while `hold` is true: a finished load keyed on it is not redone when it changes. */
export function useHeldWhile<T>(value: T, hold: boolean): T {
  // Boxed so a function value is stored, not called as an initializer or updater.
  const [held, setHeld] = useState({ value })
  if (hold) {
    return held.value
  }
  if (held.value !== value) {
    setHeld({ value })
  }
  return value
}
