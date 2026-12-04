import { useSyncExternalStore } from 'react'
import { voiceCallSpeechChunks } from '../../../../../shared/speech/voice-call/voice-call-spoken-text'

const NO_VOICES: SpeechSynthesisVoice[] = []
let cachedVoices: SpeechSynthesisVoice[] = NO_VOICES

function synth(): SpeechSynthesis | null {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
    ? window.speechSynthesis
    : null
}

function readVoices(): SpeechSynthesisVoice[] {
  const voices = synth()?.getVoices() ?? NO_VOICES
  // getVoices() returns a new array each call; keep identity stable for useSyncExternalStore.
  if (
    voices.length !== cachedVoices.length ||
    voices.some((voice, i) => voice.voiceURI !== cachedVoices[i]?.voiceURI)
  ) {
    cachedVoices = voices.length ? voices : NO_VOICES
  }
  return cachedVoices
}

function subscribeVoices(onChange: () => void): () => void {
  const engine = synth()
  engine?.addEventListener('voiceschanged', onChange)
  return () => engine?.removeEventListener('voiceschanged', onChange)
}

/** The system voices speech synthesis offers; empty where the OS has none (Linux without speech-dispatcher). */
export function useSpeechVoices(): SpeechSynthesisVoice[] {
  return useSyncExternalStore(subscribeVoices, readVoices, () => NO_VOICES)
}

/** The saved voice, else the first one for `language` ('auto' or ISO-639-1), else the system default. */
export function pickSpeechVoice(
  voices: readonly SpeechSynthesisVoice[],
  savedVoiceUri: string | undefined,
  language: string | undefined
): SpeechSynthesisVoice | null {
  const saved = savedVoiceUri ? voices.find((voice) => voice.voiceURI === savedVoiceUri) : undefined
  if (saved) {
    return saved
  }
  const code = language && language !== 'auto' ? language.toLowerCase() : null
  const forLanguage = code
    ? voices.filter((voice) => voice.lang.toLowerCase().split(/[-_]/)[0] === code)
    : []
  return (
    forLanguage.find((voice) => voice.default) ??
    forLanguage.find((voice) => voice.localService) ??
    forLanguage[0] ??
    voices.find((voice) => voice.default) ??
    voices[0] ??
    null
  )
}

export type SpeechPlayback = { done: Promise<void>; cancel: () => void }

/** Speaks `text` in sentence-sized pieces; `done` settles when the last piece ends or on cancel. */
export function speakText(
  text: string,
  voice: SpeechSynthesisVoice | null,
  rate: number
): SpeechPlayback {
  const engine = synth()
  const chunks = voiceCallSpeechChunks(text)
  if (!engine || chunks.length === 0) {
    return { done: Promise.resolve(), cancel: () => {} }
  }
  let cancelled = false
  // Chromium can drop an utterance nothing references, and then never fires its end event.
  let current: SpeechSynthesisUtterance | null = null
  let finish: () => void = () => {}
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const speakFrom = (index: number): void => {
    if (cancelled || index >= chunks.length) {
      current = null
      finish()
      return
    }
    const utterance = new SpeechSynthesisUtterance(chunks[index])
    if (voice) {
      utterance.voice = voice
      utterance.lang = voice.lang
    }
    utterance.rate = rate
    utterance.onend = () => speakFrom(index + 1)
    utterance.onerror = () => speakFrom(index + 1)
    current = utterance
    engine.speak(current)
  }
  // Cancel only what is queued: on macOS a cancel just before speak can silence the next utterance.
  if (engine.speaking || engine.pending) {
    engine.cancel()
  }
  speakFrom(0)
  return {
    done,
    cancel: () => {
      cancelled = true
      current = null
      engine.cancel()
      finish()
    }
  }
}
