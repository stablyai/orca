import { useEffect, useRef, useSyncExternalStore } from 'react'
import { getIntlLocale, subscribeTranslationScope } from '../../../i18n/i18n'
import type { PluginFrameWindow } from './plugin-frame-host-lanes'
import { postPluginFrameLocale } from './plugin-frame-locale'

/** Pushes UI language changes into a plugin frame without remounting it. */
export function usePluginFrameLocaleSync(getFrameWindow: () => PluginFrameWindow | null): void {
  const locale = useSyncExternalStore(subscribeTranslationScope, getIntlLocale, getIntlLocale)
  const sentRef = useRef<string | null>(null)
  useEffect(() => {
    if (sentRef.current === null) {
      // The hello message already carries the initial locale.
      sentRef.current = locale
      return
    }
    if (sentRef.current === locale) {
      return
    }
    sentRef.current = locale
    postPluginFrameLocale(getFrameWindow(), locale)
  }, [locale, getFrameWindow])
}
