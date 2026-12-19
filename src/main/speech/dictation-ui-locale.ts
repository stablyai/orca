import { UI_LANGUAGE_SYSTEM, type UiLanguage } from '../../shared/i18n/ui-language'
import { resolveUiLocale } from '../../shared/i18n/ui-locale'

/**
 * The app's locale, which decides how Auto-detect writes Chinese.
 * Electron-free for the plain-Node backend; the desktop passes the system locale it reads.
 */
export function dictationUiLocale(
  settings: { uiLanguage?: UiLanguage },
  systemLocale: string = Intl.DateTimeFormat().resolvedOptions().locale
): string {
  return resolveUiLocale(settings.uiLanguage ?? UI_LANGUAGE_SYSTEM, systemLocale)
}
