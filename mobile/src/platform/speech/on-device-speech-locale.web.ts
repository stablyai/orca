import { DICTATION_LANGUAGE_PHONE, speechLocaleFor } from './dictation-language-choice'

// The WebView's region can differ from the phone's, so the shell uses its own locale; older shells use this one.
export function phoneSpeechLocale(): string | undefined {
  return globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language
}

// The page reads the phone's Language choice over the bridge; the shell applies it again when dictation starts.
export function onDeviceSpeechLocale(language: string = DICTATION_LANGUAGE_PHONE): string {
  return speechLocaleFor(language, phoneSpeechLocale() ?? 'en-US')
}
