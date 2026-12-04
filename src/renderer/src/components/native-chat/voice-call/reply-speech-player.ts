import { useSyncExternalStore } from 'react'
import { voiceCallSpeechChunks } from '../../../../../shared/speech/voice-call/voice-call-spoken-text'

export type ReplySpeechStatus = 'idle' | 'speaking' | 'paused'

/** Which reply is being read aloud, by its message id, and whether it is playing or paused. */
export type ReplySpeechState = { key: string | null; status: ReplySpeechStatus }

const IDLE: ReplySpeechState = { key: null, status: 'idle' }

/** How a reading ended: read to its end, stopped by the user, or cut off by another reply starting. */
export type ReplySpeechEnd = 'finished' | 'stopped' | 'replaced'

type Session = {
  key: string
  chunks: string[]
  /** The piece playing, or the one Resume starts from. */
  index: number
  voice: SpeechSynthesisVoice | null
  rate: number
  finish: (how: ReplySpeechEnd) => void
}

let state: ReplySpeechState = IDLE
let session: Session | null = null
// Bumped for each utterance spoken, so an abandoned one's late end or error event is ignored.
let run = 0
// Chromium can drop an utterance nothing references, and then never fires its end event.
let current: SpeechSynthesisUtterance | null = null
const listeners = new Set<() => void>()

function engine(): SpeechSynthesis | null {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
    ? window.speechSynthesis
    : null
}

function setState(next: ReplySpeechState): void {
  state = next
  for (const listener of listeners) {
    listener()
  }
}

function endSession(how: ReplySpeechEnd): void {
  const ended = session
  session = null
  current = null
  setState(IDLE)
  ended?.finish(how)
}

function speakFrom(index: number): void {
  const synth = engine()
  if (!session || !synth || index >= session.chunks.length) {
    endSession('finished')
    return
  }
  session.index = index
  const mine = ++run
  const utterance = new SpeechSynthesisUtterance(session.chunks[index])
  if (session.voice) {
    utterance.voice = session.voice
    utterance.lang = session.voice.lang
  }
  utterance.rate = session.rate
  // A failed piece is skipped rather than ending the reply.
  utterance.onend = utterance.onerror = () => {
    if (mine === run && state.status === 'speaking') {
      speakFrom(index + 1)
    }
  }
  current = utterance
  synth.speak(current)
}

/**
 * Reads `text` aloud as the reply `key`, cutting off whatever else is being read. The promise settles
 * with how the reading ended, not when it pauses.
 */
export function playReplySpeech(
  key: string,
  text: string,
  voice: SpeechSynthesisVoice | null,
  rate: number
): Promise<ReplySpeechEnd> {
  // Cancelling the engine here as well would be a second cancel just before speak; the guarded one below is enough.
  if (session) {
    endSession('replaced')
  }
  // One sentence per utterance, so Resume replays at most the sentence it paused in.
  const chunks = voiceCallSpeechChunks(text, 220, false)
  const synth = engine()
  if (!synth || chunks.length === 0) {
    return Promise.resolve('finished')
  }
  // Cancel only what is queued: on macOS a cancel just before speak can silence the next utterance.
  if (synth.speaking || synth.pending) {
    synth.cancel()
  }
  return new Promise((finish) => {
    session = { key, chunks, index: 0, voice, rate, finish }
    setState({ key, status: 'speaking' })
    speakFrom(0)
  })
}

/**
 * Pauses at the current sentence. Chromium's own pause() is unreliable (some voices ignore it, and a
 * long pause can lose the utterance), so this cancels and Resume replays the sentence it stopped in.
 */
export function pauseReplySpeech(): void {
  if (!session || state.status !== 'speaking') {
    return
  }
  current = null
  setState({ key: session.key, status: 'paused' })
  engine()?.cancel()
}

export function resumeReplySpeech(): void {
  if (!session || state.status !== 'paused') {
    return
  }
  setState({ key: session.key, status: 'speaking' })
  speakFrom(session.index)
}

/** Stops the reply being read; with `key`, only if it is that reply. */
export function stopReplySpeech(key?: string): void {
  if (!session || (key !== undefined && session.key !== key)) {
    return
  }
  engine()?.cancel()
  endSession('stopped')
}

export function readReplySpeech(): ReplySpeechState {
  return state
}

export function subscribeReplySpeech(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useReplySpeech(): ReplySpeechState {
  return useSyncExternalStore(subscribeReplySpeech, readReplySpeech, readReplySpeech)
}
