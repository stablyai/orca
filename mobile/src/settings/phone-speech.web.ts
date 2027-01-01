import * as z from 'zod'
import {
  askApp,
  askAppFor,
  readAppSettings
} from '../mobile-web-shell/bridge/app-page/page-app-settings'
import {
  DICTATION_ENGINE_PREFERENCES,
  type DictationEnginePreference
} from '../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'
import { DEFAULT_DICTATION_ENGINE_PREFERENCE } from '../storage/dictation-engine-preference'
import { PHONE_SPEECH_STATUSES, type PhoneSpeechStatus } from './phone-speech-status'

const PROGRESS_POLL_MS = 500

const statusSchema = z.object({
  status: z.enum(PHONE_SPEECH_STATUSES),
  downloaded: z.number().min(0).max(1).nullable()
})
const preferenceSchema = z.enum(DICTATION_ENGINE_PREFERENCES)

export const hasPhoneSpeech = (): boolean => readAppSettings()?.phoneSpeech === true

const ask = async (locale: string) =>
  statusSchema.parse(await askAppFor({ action: 'phone-speech', locale }))

export const readPhoneSpeech = async (locale: string): Promise<PhoneSpeechStatus> =>
  (await ask(locale)).status

export async function downloadPhoneSpeech(
  locale: string,
  onProgress: (fraction: number) => void
): Promise<boolean> {
  const poll = setInterval(() => {
    void ask(locale).then(
      ({ downloaded }) => downloaded !== null && onProgress(downloaded),
      () => {}
    )
  }, PROGRESS_POLL_MS)
  try {
    return await askApp({ action: 'phone-speech-download', locale })
  } finally {
    clearInterval(poll)
  }
}

export const loadSpeechPreference = async (): Promise<DictationEnginePreference> =>
  preferenceSchema
    .catch(DEFAULT_DICTATION_ENGINE_PREFERENCE)
    .parse(await askAppFor({ action: 'speech-preference' }))

export async function saveSpeechPreference(value: DictationEnginePreference): Promise<void> {
  await askApp({ action: 'speech-preference', value })
}
