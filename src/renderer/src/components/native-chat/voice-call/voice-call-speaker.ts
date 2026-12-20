import { getIntlLocale } from '@/i18n/i18n'
import { detectSpokenLanguage } from './voice-call-language'

/** Says text aloud; a cloud voice can stand in for the system one behind this. */
export type VoiceCallSpeaker = {
  /** Resolves when done or when `signal` aborts; `fallbackLanguage` is used when the text gives no clear one. */
  speak: (text: string, signal: AbortSignal, fallbackLanguage?: string | null) => Promise<void>
  cancel: () => void
}

const VOICES_WAIT_MS = 1000
// Chromium stops long utterances after about 15 seconds; sentences stay well under that.
const MAX_UTTERANCE_CHARS = 220

function loadVoices(synth: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const voices = synth.getVoices()
  if (voices.length > 0) {
    return Promise.resolve(voices)
  }
  return new Promise((resolve) => {
    const done = (): void => {
      window.clearTimeout(timer)
      synth.removeEventListener('voiceschanged', done)
      resolve(synth.getVoices())
    }
    const timer = window.setTimeout(done, VOICES_WAIT_MS)
    synth.addEventListener('voiceschanged', done)
  })
}

function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: string
): SpeechSynthesisVoice | undefined {
  const base = lang.split('-')[0]?.toLowerCase() ?? ''
  // Local voices only: never send chat text to a network speech service without explicit opt-in.
  const matching = voices.filter(
    (voice) => voice.localService && voice.lang.toLowerCase().startsWith(base)
  )
  return matching.find((voice) => voice.lang.toLowerCase() === lang.toLowerCase()) ?? matching[0]
}

function utterancesOf(text: string): string[] {
  const sentences = text.match(/[^.!?…]+[.!?…]*\s*/g) ?? [text]
  const chunks: string[] = []
  for (const sentence of sentences) {
    const last = chunks.at(-1)
    if (last !== undefined && last.length + sentence.length <= MAX_UTTERANCE_CHARS) {
      chunks[chunks.length - 1] = last + sentence
    } else {
      chunks.push(sentence)
    }
  }
  return chunks.map((chunk) => chunk.trim()).filter((chunk) => chunk !== '')
}

function speakOne(
  synth: SpeechSynthesis,
  text: string,
  voice: SpeechSynthesisVoice
): Promise<void> {
  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = voice.lang
    utterance.voice = voice
    utterance.onend = () => resolve()
    utterance.onerror = () => resolve()
    synth.speak(utterance)
  })
}

export function createSystemVoiceCallSpeaker(): VoiceCallSpeaker {
  const synth = window.speechSynthesis
  return {
    async speak(text, signal, fallbackLanguage) {
      const lang = detectSpokenLanguage(text) ?? fallbackLanguage ?? getIntlLocale()
      const voice = pickVoice(await loadVoices(synth), lang)
      if (!voice || signal.aborted) {
        return
      }
      const onAbort = (): void => synth.cancel()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        for (const chunk of utterancesOf(text)) {
          if (signal.aborted) {
            return
          }
          await speakOne(synth, chunk, voice)
        }
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    cancel: () => synth.cancel()
  }
}
