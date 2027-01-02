import { useState } from 'react'
import { readLocalDismissed } from './linear-agent-skill-runtime'

/** Whether the prompt under this storage key was dismissed for good, and the way to do so. */
export function useRememberedDismissal(storageKey: string): [boolean, () => void] {
  const [dismissed, setDismissed] = useState(() => readLocalDismissed(storageKey))
  const [previousStorageKey, setPreviousStorageKey] = useState(storageKey)
  // Read runtime-scoped dismissal before paint so switching targets cannot flash the previous prompt state.
  if (storageKey !== previousStorageKey) {
    setPreviousStorageKey(storageKey)
    setDismissed(readLocalDismissed(storageKey))
  }
  const remember = (): void => {
    localStorage.setItem(storageKey, '1')
    setDismissed(true)
  }
  return [dismissed, remember]
}
