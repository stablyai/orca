import { onDeviceSpeechLocale } from '../../platform/speech/on-device-speech-locale'
import {
  downloadPhoneSpeech,
  loadSpeechPreference,
  readPhoneSpeech,
  saveSpeechPreference
} from '../../settings/phone-speech'
import type { BridgeAppAction, BridgeAppActResult } from '../bridge/app-page/bridge-app-page'

type SpeechAction = Extract<
  BridgeAppAction,
  { action: 'phone-speech' | 'phone-speech-download' | 'speech-preference' }
>

export function isSpeechAction(act: BridgeAppAction): act is SpeechAction {
  return (
    act.action === 'phone-speech' ||
    act.action === 'phone-speech-download' ||
    act.action === 'speech-preference'
  )
}

// How far the running download is, for a page that asks while it waits.
let downloaded: number | null = null

/** What the page's Voice screen asks of the phone's own recognizer. */
export async function serveSpeechAct(act: SpeechAction): Promise<BridgeAppActResult> {
  switch (act.action) {
    case 'phone-speech':
      return {
        done: true,
        value: { status: await readPhoneSpeech(onDeviceSpeechLocale()), downloaded }
      }
    case 'phone-speech-download':
      if (downloaded !== null) {
        return { done: false }
      }
      downloaded = 0
      try {
        const installed = await downloadPhoneSpeech(onDeviceSpeechLocale(), (fraction) => {
          downloaded = fraction
        })
        return { done: installed }
      } finally {
        downloaded = null
      }
    case 'speech-preference':
      if (act.value !== undefined) {
        await saveSpeechPreference(act.value)
        return { done: true, value: act.value }
      }
      return { done: true, value: await loadSpeechPreference() }
  }
}
