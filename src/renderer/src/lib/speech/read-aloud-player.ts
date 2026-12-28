import { useCallback, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readAloudChunks } from '#shared/speech/read-aloud/agent-reply-speech-text'
import { clampReadAloudRate, pickOnDeviceVoice } from '#shared/speech/read-aloud/read-aloud-voice'
import { useAppStore } from '@/store/index'
import { waitForSpeechSynthesisVoices } from './speech-synthesis-voices'

export type ReadAloudVoiceOptions = {
  voiceURI?: string | null
  voiceName?: string | null
  rate?: number
}

/** Where a reading came from. Hiding it lets the reading go on; `onRetired` fires once it is gone for good. */
export type ReadAloudSource = {
  key: string
  onRetired: (stop: () => void) => () => void
}

// One voice for the whole app: starting a reply replaces whatever is being read.
let speakingSourceId: string | null = null
let speakingSourceKey: string | null = null
let stopWatchingSource: (() => void) | null = null
let generation = 0
const listeners = new Set<() => void>()

function setSpeakingSource(sourceId: string | null, source?: ReadAloudSource): void {
  stopWatchingSource?.()
  stopWatchingSource = null
  speakingSourceKey = source?.key ?? null
  if (speakingSourceId === sourceId) {
    return
  }
  speakingSourceId = sourceId
  for (const listener of listeners) {
    listener()
  }
}

export function chatReadAloudSourceId(messageId: string): string {
  return `chat:${messageId}`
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
 * Reads `speechText` with the voice and rate from Settings > Voice (or `voice`),
 * replacing any reading in progress. Only on-device voices are used; a saved voice
 * that is no longer installed falls back to another one on this device.
 */
export function startReadingAloud(
  sourceId: string,
  speechText: string,
  {
    voice: options = savedVoiceOptions(),
    source
  }: { voice?: ReadAloudVoiceOptions; source?: ReadAloudSource } = {}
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
  setSpeakingSource(sourceId, source)
  stopWatchingSource = source?.onRetired(() => stopReadingAloud()) ?? null
  const speak = (voices: readonly SpeechSynthesisVoice[]): void => {
    if (run !== generation) {
      return
    }
    const voice = pickOnDeviceVoice(voices, options, navigator.language)
    if (voice === undefined) {
      setSpeakingSource(null)
      toast.error(
        translate(
          'components.settings.voice.readAloud.noVoice',
          'Orca found no on-device voice. Add one in your system settings to use Read aloud.'
        )
      )
      return
    }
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
  // Chromium fills the voice list asynchronously, and it decides which voices are on-device.
  void waitForSpeechSynthesisVoices().then(speak)
}

/** Stops the reading; with `sourceKey`, only one that came from that source. */
export function stopReadingAloud(sourceKey?: string): void {
  if (sourceKey !== undefined && sourceKey !== speakingSourceKey) {
    return
  }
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
