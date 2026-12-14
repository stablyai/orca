import { useCallback, useSyncExternalStore } from 'react'
import { readAloudChunks } from '../../../../shared/speech/read-aloud/agent-reply-speech-text'
import {
  clampReadAloudRate,
  findReadAloudVoice
} from '../../../../shared/speech/read-aloud/read-aloud-voice'
import { useAppStore } from '@/store/index'
import { waitForSpeechSynthesisVoices } from './speech-synthesis-voices'

export type ReadAloudVoiceOptions = {
  voiceURI?: string | null
  voiceName?: string | null
  rate?: number
}

// One voice for the whole app: starting a reply replaces whatever is being read.
let speakingSourceId: string | null = null
let generation = 0
const listeners = new Set<() => void>()

function setSpeakingSource(sourceId: string | null): void {
  if (speakingSourceId === sourceId) {
    return
  }
  speakingSourceId = sourceId
  for (const listener of listeners) {
    listener()
  }
}

export function readAloudSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  )
}

function savedVoiceOptions(): ReadAloudVoiceOptions {
  const voice = useAppStore.getState().settings?.voice
  return {
    voiceURI: voice?.readAloudVoiceURI,
    voiceName: voice?.readAloudVoiceName,
    rate: voice?.readAloudRate
  }
}

/**
 * Reads `speechText` with the voice and rate from Settings > Voice (or `options`),
 * replacing any reading in progress. A saved voice that is no longer installed
 * falls back to the system default.
 */
export function startReadingAloud(
  sourceId: string,
  speechText: string,
  options: ReadAloudVoiceOptions = savedVoiceOptions()
): void {
  if (!readAloudSupported()) {
    return
  }
  const synth = window.speechSynthesis
  const run = ++generation
  synth.cancel()
  const chunks = readAloudChunks(speechText)
  if (chunks.length === 0) {
    setSpeakingSource(null)
    return
  }
  setSpeakingSource(sourceId)
  const speak = (voices: readonly SpeechSynthesisVoice[]): void => {
    if (run !== generation) {
      return
    }
    const voice = findReadAloudVoice(voices, options.voiceURI, options.voiceName)
    const rate = clampReadAloudRate(options.rate)
    chunks.forEach((chunk, index) => {
      const utterance = new SpeechSynthesisUtterance(chunk)
      if (voice) {
        utterance.voice = voice
        utterance.lang = voice.lang
      }
      utterance.rate = rate
      utterance.onend = () => {
        if (run === generation && index === chunks.length - 1) {
          setSpeakingSource(null)
        }
      }
      // cancel() rejects queued chunks with interrupted/canceled; only a live run's failure ends it.
      utterance.onerror = () => {
        if (run === generation) {
          generation++
          synth.cancel()
          setSpeakingSource(null)
        }
      }
      synth.speak(utterance)
    })
  }
  if (!options.voiceURI) {
    speak([])
    return
  }
  // Chromium fills the voice list asynchronously, so a saved voice may not be listed yet.
  void waitForSpeechSynthesisVoices().then(speak)
}

export function stopReadingAloud(): void {
  generation++
  if (readAloudSupported()) {
    window.speechSynthesis.cancel()
  }
  setSpeakingSource(null)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useReadingAloud(sourceId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => speakingSourceId === sourceId, [sourceId])
  )
}

export function isReadingAloud(sourceId: string): boolean {
  return speakingSourceId === sourceId
}
