import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { FRAME_EVENTS, type PluginFrameLocale } from '#shared/plugins/frames/plugin-frame-bridge'
import { pluginEvent } from '#shared/plugins/frames/plugin-protocol'
import { getUiLanguageTag, subscribeTranslationScope } from '@/i18n/i18n'
import type { PluginFrameWindow } from './plugin-frame-host-lanes'

/** Updates a loaded frame's UI locale in place; remounting would discard the plugin's state. */
export function postPluginFrameLocale(
  frameWindow: PluginFrameWindow | null | undefined,
  locale: string = getUiLanguageTag()
): void {
  const payload: PluginFrameLocale = { locale }
  frameWindow?.postMessage(pluginEvent(FRAME_EVENTS.locale, payload), '*')
}

/** Pushes UI locale changes into a plugin frame without remounting it, deduped against hello. */
export function usePluginFrameLocaleSync(
  getFrameWindow: () => PluginFrameWindow | null,
  frameKey: string | null
): (locale: string) => void {
  const lastLocaleRef = useRef<string | null>(null)
  const helloReceivedRef = useRef(false)
  const frameKeyRef = useRef<string | null>(frameKey)

  useLayoutEffect(() => {
    if (frameKeyRef.current !== frameKey) {
      frameKeyRef.current = frameKey
      helloReceivedRef.current = false
    }
  }, [frameKey])

  const recordHelloLocale = useCallback((locale: string): void => {
    helloReceivedRef.current = true
    lastLocaleRef.current = locale
  }, [])

  useEffect(() => {
    const sync = (): void => {
      const next = getUiLanguageTag()
      if (lastLocaleRef.current === null) {
        lastLocaleRef.current = next
        return
      }
      if (next === lastLocaleRef.current) {
        return
      }
      lastLocaleRef.current = next
      if (helloReceivedRef.current) {
        postPluginFrameLocale(getFrameWindow(), next)
      }
    }
    sync()
    return subscribeTranslationScope(sync)
  }, [getFrameWindow])

  return recordHelloLocale
}
