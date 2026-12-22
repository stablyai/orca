import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  DICTATION_LANGUAGE_PHONE,
  isDictationLanguageChoice
} from '../platform/speech/dictation-language-choice'

// The language the phone transcribes dictation in. Phone-only: the shell reads it when the page asks about or starts the phone's recognizer.
const DICTATION_LANGUAGE_KEY = 'orca:dictationLanguage'

// The shell reads it before every dictation's status and mic start; only this module writes it, so keep it in memory once read.
let cached: string | null = null

export async function loadDictationLanguage(): Promise<string> {
  if (cached !== null) {
    return cached
  }
  try {
    const raw = await AsyncStorage.getItem(DICTATION_LANGUAGE_KEY)
    // A save during the read wins over what the read found.
    cached ??= isDictationLanguageChoice(raw) ? raw : DICTATION_LANGUAGE_PHONE
    return cached
  } catch {
    return cached ?? DICTATION_LANGUAGE_PHONE
  }
}

export async function saveDictationLanguage(language: string): Promise<void> {
  cached = language
  await AsyncStorage.setItem(DICTATION_LANGUAGE_KEY, language)
}
