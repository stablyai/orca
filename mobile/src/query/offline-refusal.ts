import { useEffect, useState } from 'react'
import { translate } from '../i18n/mobile-i18n'

const REFUSAL_MS = 4_000

/** Why a write did not go while the computer is out. It is never queued, so it says nothing changed. */
export function offlineRefusal(): string {
  return translate(
    'common.offline.nothingChanged',
    'Can’t reach your computer. Nothing was changed.'
  )
}

/**
 * A screen's last action failure. A refusal for being offline leaves by itself, at the latest when the computer
 * is back: until then the offline line says why.
 */
export function useActionError(connected: boolean) {
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    // The refusal reaches here as its words, through the same catch as Git's own errors.
    if (error === null || error !== offlineRefusal()) {
      return undefined
    }
    const timer = setTimeout(() => setError(null), connected ? 0 : REFUSAL_MS)
    return () => clearTimeout(timer)
  }, [connected, error])
  return [error, setError] as const
}
