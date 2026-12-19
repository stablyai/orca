import {
  isPluginUiLanguage,
  normalizeUiLanguage,
  UI_LANGUAGE_NATIVE_NAMES,
  UI_LANGUAGE_SYSTEM,
  type UiLanguage
} from '../../../../shared/i18n/ui-language'
import {
  getRendererLanguageDetection,
  type SupportedUiLocale
} from '../../../../shared/i18n/ui-locale'

/** Locale that "Switch back" resolves to; keeps System aligned with its displayed native name. */
export function previousUiLanguageLocale(
  previous: UiLanguage | null | undefined
): SupportedUiLocale {
  const language = normalizeUiLanguage(previous ?? 'en')
  if (isPluginUiLanguage(language)) {
    return 'en'
  }
  if (language !== UI_LANGUAGE_SYSTEM) {
    return language
  }
  const detection = getRendererLanguageDetection()
  return detection.status === 'unsupported' ? 'en' : detection.locale
}

/**
 * Untranslated name of the language "Switch back" restores; the active pack may be broken.
 * System names what it resolves to, e.g. "English (System)" when the device locale is unsupported.
 */
export function previousUiLanguageName(previous: UiLanguage | null | undefined): string {
  const language = normalizeUiLanguage(previous ?? 'en')
  const resolved = previousUiLanguageLocale(previous)
  return language === UI_LANGUAGE_SYSTEM
    ? `${UI_LANGUAGE_NATIVE_NAMES[resolved]} (System)`
    : UI_LANGUAGE_NATIVE_NAMES[resolved]
}
