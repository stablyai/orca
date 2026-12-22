// A user's local pick over a program-owned value; any change in the program's value discards it.
import { useCallback, useState } from 'react'

/** `programValue` until the user overrides it; the override lasts until the program sends a new value. */
export function useTspLocalOverride<T>(programValue: T): [value: T, override: (value: T) => void] {
  const [seen, setSeen] = useState(programValue)
  const [local, setLocal] = useState<{ value: T } | null>(null)
  const programChanged = !Object.is(seen, programValue)
  if (programChanged) {
    // Render-time reset: an old override must not revive when the program returns to an earlier value.
    setSeen(programValue)
    setLocal(null)
  }
  const override = useCallback((value: T) => setLocal({ value }), [])
  return [local && !programChanged ? local.value : programValue, override]
}
