import {
  DICTATION_LANGUAGE_PHONE,
  isDictationLanguageChoice
} from '../../platform/speech/dictation-language-choice'
import { onDeviceSpeechLocale } from '../../platform/speech/on-device-speech-locale'
import {
  activeSpeechDownload,
  clearScheduledInstall,
  speechInstallScheduled,
  startSpeechDownload
} from '../../platform/speech/speech-download-tracker'
import {
  downloadPhoneSpeech,
  loadSpeechLanguage,
  loadSpeechPreference,
  readPhoneSpeech,
  saveSpeechLanguage,
  saveSpeechPreference
} from '../../settings/phone-speech'
import type { BridgeAppAction, BridgeAppActResult } from '../bridge/app-page/bridge-app-page'

type SpeechAction = Extract<
  BridgeAppAction,
  { action: 'phone-speech' | 'phone-speech-download' | 'speech-preference' | 'speech-language' }
>

export function isSpeechAction(act: BridgeAppAction): act is SpeechAction {
  return (
    act.action === 'phone-speech' ||
    act.action === 'phone-speech-download' ||
    act.action === 'speech-preference' ||
    act.action === 'speech-language'
  )
}

// The shell's own locale with the phone's Language choice, never the WebView's, so settings and the mic agree.
async function chosenSpeechLocale(): Promise<string> {
  return onDeviceSpeechLocale(await loadSpeechLanguage().catch(() => DICTATION_LANGUAGE_PHONE))
}

/** What the page's Voice screen asks of the phone's own recognizer. */
export async function serveSpeechAct(act: SpeechAction): Promise<BridgeAppActResult> {
  switch (act.action) {
    case 'phone-speech': {
      const locale = await chosenSpeechLocale()
      const running = activeSpeechDownload(locale)
      if (running !== null) {
        return { done: true, value: { status: 'needs-download', downloaded: running.fraction } }
      }
      const { status } = await readPhoneSpeech(locale)
      if (status === 'needs-download' && speechInstallScheduled(locale)) {
        // The OS took the install and says nothing when it ends: the page keeps asking until it is ready or the hold lapses.
        return { done: true, value: { status: 'checking', downloaded: null } }
      }
      if (status !== 'needs-download' && status !== 'checking') {
        clearScheduledInstall(locale)
      }
      return { done: true, value: { status, downloaded: null } }
    }
    case 'phone-speech-download': {
      const started = startSpeechDownload(await chosenSpeechLocale(), downloadPhoneSpeech)
      if (started === null) {
        return { done: false }
      }
      const outcome = await started.done
      return { done: outcome === 'installed', value: outcome }
    }
    case 'speech-preference':
      if (act.value !== undefined) {
        await saveSpeechPreference(act.value)
      }
      return { done: true, value: await loadSpeechPreference() }
    case 'speech-language':
      if (act.value !== undefined && isDictationLanguageChoice(act.value)) {
        await saveSpeechLanguage(act.value)
      }
      return { done: true, value: await loadSpeechLanguage() }
  }
}
