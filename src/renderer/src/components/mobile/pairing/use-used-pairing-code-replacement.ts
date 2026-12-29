import { useState } from 'react'
import { usePairingOfferExpiry } from '../use-pairing-offer-expiry'

/** Calls `replace` once, while visible, after a phone joins the list: a code pairs one phone only. */
export function useUsedPairingCodeReplacement(
  pairingUrl: string | null,
  /** Null until the list is loaded, so phones paired earlier do not count. */
  deviceCount: number | null,
  replace: () => void
): void {
  const [seenCount, setSeenCount] = useState(deviceCount)
  const [usedUrl, setUsedUrl] = useState<string | null>(null)
  if (deviceCount !== seenCount) {
    setSeenCount(deviceCount)
    if (deviceCount !== null && seenCount !== null && deviceCount > seenCount) {
      setUsedUrl(pairingUrl)
    }
  }

  usePairingOfferExpiry(usedUrl !== null && usedUrl === pairingUrl ? 0 : null, () => {
    setUsedUrl(null)
    replace()
  })
}
