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

// Every call's speaker shares the system's one speech queue, whose cancel() empties all of it. So
// the queue only ever holds one utterance, each speaker waiting its turn, and a speaker cancels
// only while that utterance is its own: hanging up one call never cuts another call's reply.
let turn: Promise<void> = Promise.resolve()
let speaking: { owner: object; done: () => void } | null = null

function speakOne(
  synth: SpeechSynthesis,
  owner: object,
  text: string,
  voice: SpeechSynthesisVoice,
  signal: AbortSignal
): Promise<void> {
  const said = turn.then(
    () =>
      new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve()
          return
        }
        const utterance = new SpeechSynthesisUtterance(text)
        utterance.lang = voice.lang
        utterance.voice = voice
        const done = (): void => {
          if (speaking?.done === done) {
            speaking = null
          }
          resolve()
        }
        utterance.onend = done
        utterance.onerror = done
        speaking = { owner, done }
        synth.speak(utterance)
      })
  )
  turn = said
  return said
}

export function createSystemVoiceCallSpeaker(): VoiceCallSpeaker {
  const synth = window.speechSynthesis
  const owner = {}
  const cancel = (): void => {
    if (speaking?.owner === owner) {
      const { done } = speaking
      synth.cancel()
      // The next speaker's turn never waits on the cancelled utterance's own event.
      done()
    }
  }
  return {
    async speak(text, signal, fallbackLanguage) {
      const lang = detectSpokenLanguage(text) ?? fallbackLanguage ?? getIntlLocale()
      const voice = pickVoice(await loadVoices(synth), lang)
      if (!voice || signal.aborted) {
        return
      }
      // Aborted while another call speaks, this one stops waiting for its turn.
      let stopWaiting = (): void => {}
      const aborted = new Promise<void>((resolve) => {
        stopWaiting = resolve
      })
      const onAbort = (): void => {
        cancel()
        stopWaiting()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        for (const chunk of utterancesOf(text)) {
          if (signal.aborted) {
            return
          }
          await Promise.race([speakOne(synth, owner, chunk, voice, signal), aborted])
        }
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    cancel
  }
}
