import { DICTATION_LANGUAGES } from '../../../../src/shared/speech/models/dictation-language'

// The phone's own Language choice for dictation: follow the phone, or one language from the computer's list.
export const DICTATION_LANGUAGE_PHONE = 'phone'

export function isDictationLanguageChoice(value: unknown): value is string {
  return (
    value === DICTATION_LANGUAGE_PHONE ||
    (typeof value === 'string' && DICTATION_LANGUAGES.includes(value))
  )
}

// The locale the phone's recognizer is asked for. A bare language ("ca") lets each recognizer pick its usual region.
export function speechLocaleFor(language: string, phoneLocale: string | undefined): string {
  if (language === DICTATION_LANGUAGE_PHONE) {
    return phoneLocale ?? 'en-US'
  }
  // A phone already set to this language keeps its own region (es-MX), as it did before this choice existed.
  return phoneLocale?.split(/[-_]/)[0].toLowerCase() === language ? phoneLocale : language
}
