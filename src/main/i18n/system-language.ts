import {
  getAppEnvironment,
  hasAppEnvironment,
  type AppEnvironment
} from '#shared/app-lifecycle/app-environment'
import {
  DEFAULT_UI_LOCALE,
  detectUiLanguage,
  type UiLanguageDetection
} from '#shared/i18n/ui-locale'

let snapshot: UiLanguageDetection | null | undefined

export function getSystemLanguageDetection(
  browserPreferences?: readonly string[]
): UiLanguageDetection | null {
  if (snapshot === undefined) {
    try {
      if (!hasAppEnvironment()) {
        return null
      }
      const env = getAppEnvironment()
      if (env.isAppReady && !env.isAppReady()) {
        // Pre-ready startup-failure dialogs still need a language; cache only the post-ready read.
        return readNativeLanguageDetection(env)
      }
      snapshot = readNativeLanguageDetection(env)
    } catch {
      snapshot = null
    }
  }
  if (snapshot === null && browserPreferences) {
    snapshot = detectUiLanguage(browserPreferences, 'browser-fallback')
  }
  return snapshot
}

/** The user's system language, even one Orca's own text isn't translated into. */
export function getSystemLanguageTag(): string {
  return getSystemLanguageDetection()?.detectedTag ?? DEFAULT_UI_LOCALE
}

function readNativeLanguageDetection(env: AppEnvironment): UiLanguageDetection | null {
  try {
    const preferences = env.getPreferredSystemLanguages?.() ?? []
    return preferences.length ? detectUiLanguage(preferences, 'native') : null
  } catch {
    return null
  }
}
