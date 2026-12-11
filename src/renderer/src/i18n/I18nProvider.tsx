import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { lazyWithRetry as lazy } from '../app-shell/startup/lazy-with-retry'
import { useAppStore } from '../store'
import { i18n, loadRendererUiLanguage, RendererLanguageLoadError } from './i18n'
import type { PluginLanguagePackRegistration } from '../../../shared/plugins/artifacts/plugin-language-pack-artifact'
import { isPluginUiLanguage } from '../../../shared/i18n/ui-language'
import { initializeLanguageDetection, useLanguageReadiness } from './language-readiness'
import { TranslationScopeProvider } from './translation-scope-provider'

const LazyPluginLanguagePackSync = lazy(() =>
  import('./PluginLanguagePackSync').then((module) => ({
    default: module.PluginLanguagePackSync
  }))
)

export function I18nProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const uiLanguage = useAppStore((state) => state.settings?.uiLanguage ?? null)
  const retryCount = useLanguageReadiness((state) => state.retryCount)
  const systemLocale = useLanguageReadiness((state) =>
    uiLanguage === 'system' ? state.detection?.locale : null
  )
  const generation = useRef(0)
  const [pluginActivePack, setPluginActivePack] = useState<
    PluginLanguagePackRegistration | undefined
  >(undefined)
  // The store keeps unchanged packs by reference, so this changes only when the selected pack's content does.
  const isPluginLanguage = isPluginUiLanguage(uiLanguage)
  const activePack = isPluginLanguage ? pluginActivePack : undefined

  useEffect(() => {
    if (uiLanguage === null) {
      return
    }
    const request = ++generation.current
    let cancelled = false
    const applyLocale = async (locale: string, error: boolean): Promise<void> => {
      if (cancelled || request !== generation.current) {
        return
      }
      await i18n.changeLanguage(locale)
      if (!cancelled && request === generation.current) {
        useLanguageReadiness.setState({ ready: true, error, loading: false })
      }
    }
    useLanguageReadiness.setState({ loading: true })
    void (async () => {
      const detection = initializeLanguageDetection()
      try {
        if (uiLanguage === 'system') {
          await detection
          if (cancelled || request !== generation.current) {
            return
          }
        }
        const [, locale] = await Promise.all([detection, loadRendererUiLanguage(uiLanguage)])
        await applyLocale(locale, false)
      } catch (error) {
        await detection
        await applyLocale('en', true)
        if (error instanceof RendererLanguageLoadError) {
          try {
            // A slow startup must not leave a successfully loaded saved language on English.
            await applyLocale(await error.completion, false)
          } catch {
            // A failed request stays on English until the user retries.
          }
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [uiLanguage, activePack, retryCount, systemLocale])

  // initReactI18next already binds useTranslation to this instance.
  return (
    <TranslationScopeProvider>
      {isPluginLanguage ? (
        <Suspense fallback={null}>
          <LazyPluginLanguagePackSync
            uiLanguage={uiLanguage}
            onActivePackChange={setPluginActivePack}
          />
        </Suspense>
      ) : null}
      {children}
    </TranslationScopeProvider>
  )
}
