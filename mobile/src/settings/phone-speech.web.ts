import * as z from 'zod'
import type { SpeechDownloadOutcome } from '@orca/expo-two-way-audio'
import {
  askApp,
  askAppFor,
  readAppSettings
} from '../mobile-web-shell/bridge/app-page/page-app-settings'
import { DICTATION_LANGUAGE_PHONE } from '../platform/speech/dictation-language-choice'
import {
  DICTATION_ENGINE_PREFERENCES,
  type DictationEnginePreference
} from '../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'
import { DEFAULT_DICTATION_ENGINE_PREFERENCE } from '../storage/dictation-engine-preference'
import { PHONE_SPEECH_STATUSES, type PhoneSpeechReading } from './phone-speech-status'

const statusSchema = z.object({
  status: z.enum(PHONE_SPEECH_STATUSES),
  downloaded: z.number().min(0).max(1).nullable()
})
const outcomeSchema = z.enum(['installed', 'scheduled', 'failed'])
const languageSchema = z.string().catch(DICTATION_LANGUAGE_PHONE)
const preferenceSchema = z.enum(DICTATION_ENGINE_PREFERENCES)

export const hasPhoneSpeech = (): boolean => readAppSettings()?.phoneSpeech === true

const ask = async (locale: string) =>
  statusSchema.parse(await askAppFor({ action: 'phone-speech', locale }))

/** `downloaded` is the running download's progress for this language, whichever page started it. */
export const readPhoneSpeech = (locale: string): Promise<PhoneSpeechReading> => ask(locale)

/** The page reads progress by asking again; the phone owns the download. */
export async function downloadPhoneSpeech(locale: string): Promise<SpeechDownloadOutcome> {
  return outcomeSchema
    .catch('failed')
    .parse(await askAppFor({ action: 'phone-speech-download', locale }))
}

export const loadSpeechPreference = async (): Promise<DictationEnginePreference> =>
  preferenceSchema
    .catch(DEFAULT_DICTATION_ENGINE_PREFERENCE)
    .parse(await askAppFor({ action: 'speech-preference' }))

export async function saveSpeechPreference(value: DictationEnginePreference): Promise<void> {
  await askApp({ action: 'speech-preference', value })
}

export const loadSpeechLanguage = async (): Promise<string> =>
  languageSchema.parse(await askAppFor({ action: 'speech-language' }))

export async function saveSpeechLanguage(value: string): Promise<void> {
  await askApp({ action: 'speech-language', value })
}
