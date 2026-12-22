import {
  addExpoTwoWayAudioEventListener,
  hasNativeSpeech,
  speechAvailability,
  speechDownload,
  type SpeechDownloadOutcome
} from '@orca/expo-two-way-audio'
import { isSpeechBusyError } from '../platform/speech/native-speech'
import {
  loadDictationEnginePreference,
  saveDictationEnginePreference
} from '../storage/dictation-engine-preference'
import { speechDownloadLanguageMatches } from '../platform/speech/speech-download-tracker'
import {
  loadDictationLanguage,
  saveDictationLanguage
} from '../storage/dictation-language-preference'
import type { PhoneSpeechReading, PhoneSpeechStatus } from './phone-speech-status'

/** An app built before on-device speech has nothing to choose between. */
export const hasPhoneSpeech = (): boolean => hasNativeSpeech()

/** `checking` is a busy speech service, to be asked again; it is never read as unsupported. */
export async function readPhoneSpeech(locale: string): Promise<PhoneSpeechReading> {
  const status = await speechAvailability(locale).then(
    (available): PhoneSpeechStatus => available.status,
    (error): PhoneSpeechStatus => (isSpeechBusyError(error) ? 'checking' : 'unsupported')
  )
  return { status, downloaded: null }
}

/** How it ended; a thrown download is a failed one. */
export async function downloadPhoneSpeech(
  locale: string,
  // The page cannot hear events; it reads progress through readPhoneSpeech instead.
  onProgress: (fraction: number) => void = () => {}
): Promise<SpeechDownloadOutcome> {
  // Events name the resolved locale; another language's download must not move this one's bar.
  const progress = addExpoTwoWayAudioEventListener('onSpeechDownloadProgress', (event) => {
    if (speechDownloadLanguageMatches(event.locale, locale)) {
      onProgress(Math.min(1, Math.max(0, event.fraction)))
    }
  })
  try {
    return await speechDownload(locale).catch((): SpeechDownloadOutcome => 'failed')
  } finally {
    progress.remove()
  }
}

export const loadSpeechPreference = loadDictationEnginePreference
export const saveSpeechPreference = saveDictationEnginePreference
export const loadSpeechLanguage = loadDictationLanguage
export const saveSpeechLanguage = saveDictationLanguage
