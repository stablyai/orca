import { useCallback, useRef, useState } from 'react'
import { useOnDeviceSpeech } from '../../platform/speech/on-device-speech'
import {
  chooseMobileDictationRoute,
  type MobileDictationRoute
} from './mobile-dictation-device-engine'

// A busy phone is not ready, but "This phone" still must not send a tap to computer setup.
export function usePhoneDictationReady() {
  const speech = useOnDeviceSpeech()
  const [route, setRoute] = useState<MobileDictationRoute>({ kind: 'host' })
  // A pending or busy phone needs another check on tap before we can require computer setup.
  const usesHostRef = useRef<boolean | null>(null)
  const readRef = useRef(0)
  const refresh = useCallback(async () => {
    const read = ++readRef.current
    usesHostRef.current = speech === null ? true : null
    const next = await chooseMobileDictationRoute(speech)
    if (read === readRef.current) {
      usesHostRef.current = next.kind === 'host' && next.phoneBusy ? null : next.kind === 'host'
      setRoute(next)
    }
  }, [speech])
  const phoneKeepsMic =
    (route.kind === 'device' && !route.fallback) ||
    (route.kind === 'phone-unavailable' && route.busy)
  return { ready: route.kind === 'device', phoneKeepsMic, usesHostRef, refresh }
}
