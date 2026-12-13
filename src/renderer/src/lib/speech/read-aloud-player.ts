import { useCallback, useSyncExternalStore } from 'react'
import { readAloudChunks } from '../../../../shared/speech/read-aloud/agent-reply-speech-text'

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

/** Reads `speechText` with the system's default voice, replacing any reading in progress. */
export function startReadingAloud(sourceId: string, speechText: string): void {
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
  chunks.forEach((chunk, index) => {
    const utterance = new SpeechSynthesisUtterance(chunk)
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
