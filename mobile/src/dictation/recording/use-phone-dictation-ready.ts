import { useCallback, useRef, useState } from 'react'
import { useOnDeviceSpeech } from '../../platform/speech/on-device-speech'
import {
  chooseMobileDictationRoute,
  isPhoneOnlyRoute,
  type MobileDictationRoute
} from './mobile-dictation-device-engine'

// A busy phone is not ready, but "This phone" still must not send a tap to computer setup.
export function usePhoneDictationReady() {
  const speech = useOnDeviceSpeech()
  const [route, setRoute] = useState<MobileDictationRoute | null>(null)
  const lastRoute = useRef(route)
  const pending = useRef<Promise<MobileDictationRoute> | null>(null)
  const refresh = useCallback(() => {
    const read: Promise<MobileDictationRoute> = chooseMobileDictationRoute(
      speech,
      isPhoneOnlyRoute(lastRoute.current)
    ).then((next) => {
      // A tap waiting through a reconnect follows the newer foreground read.
      if (read !== pending.current) {
        return pending.current ?? lastRoute.current ?? next
      }
      pending.current = null
      lastRoute.current = next
      setRoute(next)
      return next
    })
    pending.current = read
  }, [speech])
  const phoneKeepsMic =
    (route?.kind === 'device' && !route.fallback) ||
    (route?.kind === 'phone-unavailable' && route.busy)
  const atPress = useCallback(
    () => ({
      usesHost: speech === null || (!pending.current && lastRoute.current?.kind === 'host'),
      pendingRoute: speech ? pending.current : null,
      phoneOnly: isPhoneOnlyRoute(lastRoute.current)
    }),
    [speech]
  )
  return {
    ready: speech !== null && route?.kind === 'device',
    phoneKeepsMic,
    atPress,
    refresh
  }
}
