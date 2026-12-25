import { useCallback, useEffect, useRef } from 'react'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { pluginEvent } from '../../../../../shared/plugins/frames/plugin-protocol'
import { getIntlLocale, subscribeTranslationScope } from '@/i18n/i18n'
import type { PluginFrameWindow } from './plugin-frame-host-lanes'

/** Updates a loaded frame's UI locale in place; remounting would discard the plugin's state. */
export function postPluginFrameLocale(
  frameWindow: PluginFrameWindow | null | undefined,
  locale: string = getIntlLocale()
): void {
  frameWindow?.postMessage(pluginEvent(FRAME_EVENTS.locale, { locale }), '*')
}

/** Pushes UI locale changes into a plugin frame without remounting it, deduped against hello. */
export function usePluginFrameLocaleSync(
  getFrameWindow: () => PluginFrameWindow | null
): (locale: string) => void {
  const lastLocaleRef = useRef<string | null>(null)
  const recordHelloLocale = useCallback((locale: string): void => {
    lastLocaleRef.current = locale
  }, [])

  useEffect(() => {
    const sync = (): void => {
      const next = getIntlLocale()
      if (lastLocaleRef.current === null) {
        lastLocaleRef.current = next
        return
      }
      if (next === lastLocaleRef.current) {
        return
      }
      lastLocaleRef.current = next
      postPluginFrameLocale(getFrameWindow(), next)
    }
    sync()
    return subscribeTranslationScope(sync)
  }, [getFrameWindow])

  return recordHelloLocale
}
