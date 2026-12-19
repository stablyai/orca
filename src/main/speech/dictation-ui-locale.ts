import { UI_LANGUAGE_SYSTEM, type UiLanguage } from '../../shared/i18n/ui-language'
import { resolveUiLocale } from '../../shared/i18n/ui-locale'
import { getSpeechHostSystemLocale } from './speech-runtime-service'

/**
 * The app's locale, which decides how Auto-detect writes Chinese. Every route reads the host's
 * system locale the same way; a host that supplies none (headless) uses the runtime's default.
 */
export function dictationUiLocale(settings: { uiLanguage?: UiLanguage }): string {
  const systemLocale = getSpeechHostSystemLocale() ?? Intl.DateTimeFormat().resolvedOptions().locale
  return resolveUiLocale(settings.uiLanguage ?? UI_LANGUAGE_SYSTEM, systemLocale)
}
