import { useEffect, useEffectEvent, useState } from 'react'
import { errorMessage } from '#shared/errors/error-message'
import { translate } from '../i18n/mobile-i18n'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'

const REFUSAL_MS = 4_000
// The words travel as an error message, and the language can change while they show.
const said = new Set<string>()

/** Why a write did not go while the computer is out. It is never queued, so it says nothing changed. */
export function offlineRefusal(): string {
  const words = translate(
    'common.offline.nothingChanged',
    'Can’t reach your computer. Nothing was changed.'
  )
  said.add(words)
  return words
}

export const isOfflineRefusal = (error: unknown): boolean => said.has(errorMessage(error))

const lost = new Set<string>()

/** What to say of a write whose reply went with the connection: it may have landed. Null for any other failure. */
export function lostWriteText(error: unknown): string | null {
  if (!isRpcDeliveryUnknown(error)) {
    return null
  }
  const words = translate(
    'common.offline.mayHaveGoneThrough',
    'The connection dropped. This may still have gone through, so check before you try again.'
  )
  lost.add(words)
  return words
}

export const isLostWriteText = (text: string): boolean => lost.has(text)

/**
 * A refusal for being offline leaves by itself, at the latest when the computer is back: until then the offline
 * line says why.
 */
export function useRefusalExpiry(refused: boolean, connected: boolean, clear: () => void): void {
  const expire = useEffectEvent(clear)
  useEffect(() => {
    if (!refused) {
      return undefined
    }
    const timer = setTimeout(expire, connected ? 0 : REFUSAL_MS)
    return () => clearTimeout(timer)
  }, [connected, refused])
}

/** A screen's last action failure. */
export function useActionError(connected: boolean) {
  const [error, setError] = useState<string | null>(null)
  useRefusalExpiry(error !== null && isOfflineRefusal(error), connected, () => setError(null))
  return [error, setError] as const
}
