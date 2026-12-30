import {
  addExpoTwoWayAudioEventListener,
  hasNativeSpeech,
  speechAvailability,
  speechDownload
} from '@orca/expo-two-way-audio'
import { isSpeechBusyError } from '../platform/speech/native-speech'
import {
  loadDictationEnginePreferenceForSettings,
  saveDictationEnginePreference
} from '../storage/dictation-engine-preference'
import type { PhoneSpeechStatus } from './phone-speech-status'

/** An app built before on-device speech has nothing to choose between. */
export const hasPhoneSpeech = (): boolean => hasNativeSpeech()

/** `checking` is a busy speech service, to be asked again; it is never read as unsupported. */
export async function readPhoneSpeech(locale: string): Promise<PhoneSpeechStatus> {
  try {
    return (await speechAvailability(locale)).status
  } catch (error) {
    return isSpeechBusyError(error) ? 'checking' : 'unsupported'
  }
}

/** False when the phone refused it or it failed. */
export async function downloadPhoneSpeech(
  locale: string,
  onProgress: (fraction: number) => void
): Promise<boolean> {
  const progress = addExpoTwoWayAudioEventListener('onSpeechDownloadProgress', (event) =>
    onProgress(Math.min(1, Math.max(0, event.fraction)))
  )
  try {
    return await speechDownload(locale).catch(() => false)
  } finally {
    progress.remove()
  }
}

export const loadSpeechPreference = loadDictationEnginePreferenceForSettings
export const saveSpeechPreference = saveDictationEnginePreference
