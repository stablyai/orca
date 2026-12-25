import {
  getAppEnvironment,
  hasAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { detectUiLanguage, type UiLanguageDetection } from '../../shared/i18n/ui-locale'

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

export function resetSystemLanguageDetectionForTests(): void {
  snapshot = undefined
}

function readNativeLanguageDetection(env: AppEnvironment): UiLanguageDetection | null {
  try {
    const preferences = env.getPreferredSystemLanguages?.() ?? []
    return preferences.length ? detectUiLanguage(preferences, 'native') : null
  } catch {
    return null
  }
}
