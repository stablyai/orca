import { useState } from 'react'

function read(key: string): boolean {
  try {
    return window.localStorage?.getItem(key) === '1'
  } catch {
    return false
  }
}

/** Remembers on this device that a hint was closed. */
export function useQuiboDismissed(key: string): { dismissed: boolean; dismiss: () => void } {
  const [closed, setClosed] = useState<string | null>(null)
  return {
    dismissed: closed === key || read(key),
    dismiss: () => {
      setClosed(key)
      try {
        window.localStorage?.setItem(key, '1')
      } catch {
        /* closed until the next start */
      }
    }
  }
}
