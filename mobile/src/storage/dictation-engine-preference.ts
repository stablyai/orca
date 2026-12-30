import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  DICTATION_ENGINE_PREFERENCES,
  type DictationEnginePreference
} from '../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'

// Where the phone transcribes dictation. Phone-only: the shell answers it to the page with the speech status.
const DICTATION_ENGINE_PREFERENCE_KEY = 'orca:dictationEngine'

const DEFAULT_DICTATION_ENGINE_PREFERENCE: DictationEnginePreference = 'automatic'

// The shell reads it before every dictation's status and mic start; only this module writes it, so keep it in memory once read.
let cached: DictationEnginePreference | null = null
let pendingWrite = Promise.resolve()

function storedPreference(raw: string | null): DictationEnginePreference {
  if (raw === null) {
    return DEFAULT_DICTATION_ENGINE_PREFERENCE
  }
  const preference = DICTATION_ENGINE_PREFERENCES.find((known) => known === raw)
  if (!preference) {
    throw new Error('Invalid dictation engine preference')
  }
  return preference
}

async function readPreference(): Promise<DictationEnginePreference> {
  if (cached === null) {
    const raw = await AsyncStorage.getItem(DICTATION_ENGINE_PREFERENCE_KEY)
    // A save during the read wins over what the read found.
    cached ??= storedPreference(raw)
  }
  return cached
}

// Capture uses the last confirmed choice without waiting on a Settings write.
export function loadDictationEnginePreference(): Promise<DictationEnginePreference> {
  return readPreference().catch(() => cached ?? DEFAULT_DICTATION_ENGINE_PREFERENCE)
}

export async function loadDictationEnginePreferenceForSettings(): Promise<DictationEnginePreference> {
  await pendingWrite
  return readPreference()
}

export function saveDictationEnginePreference(
  preference: DictationEnginePreference
): Promise<void> {
  const write = pendingWrite.then(async () => {
    await AsyncStorage.setItem(DICTATION_ENGINE_PREFERENCE_KEY, preference)
    cached = preference
  })
  // A reopened screen waits for the save, even if the previous screen has gone away.
  pendingWrite = write.catch(() => {})
  return write
}
