import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { playReplySpeech, stopReplySpeech } from './reply-speech-player'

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

/** Reads `text` aloud as the reply `key` through the shared player, so its row shows Pause and Stop. */
export function speakText(
  key: string,
  text: string,
  voice: SpeechSynthesisVoice | null,
  rate: number
): SpeechPlayback {
  return { done: playReplySpeech(key, text, voice, rate), cancel: () => stopReplySpeech(key) }
}

/** The voice and speed replies are read with: Settings > Voice > Voice calls. */
export function useReplySpeechVoice(): { voice: SpeechSynthesisVoice | null; rate: number } {
  const voices = useSpeechVoices()
  const voiceSettings = useAppStore((store) => store.settings?.voice)
  return {
    voice: pickSpeechVoice(voices, voiceSettings?.callReplyVoice, voiceSettings?.dictationLanguage),
    rate: voiceSettings?.callReplyRate ?? 1
  }
}
