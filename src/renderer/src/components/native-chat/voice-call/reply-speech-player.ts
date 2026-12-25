import { useSyncExternalStore } from 'react'
import { voiceCallSpeechChunks } from '../../../../../shared/speech/voice-call/voice-call-spoken-text'

export type ReplySpeechStatus = 'idle' | 'speaking' | 'paused'

/** Which reply is being read aloud, by its message id, and whether it is playing or paused. */
export type ReplySpeechState = { key: string | null; status: ReplySpeechStatus }

const IDLE: ReplySpeechState = { key: null, status: 'idle' }

/** How a reading ended: read to its end, never heard, stopped by the user, or cut off by another reply. */
export type ReplySpeechEnd = 'finished' | 'failed' | 'stopped' | 'replaced'

type Session = {
  key: string
  chunks: string[]
  /** The piece playing, or the one Resume starts from. */
  index: number
  voice: SpeechSynthesisVoice | null
  rate: number
  /** Whether any sentence started, or one errored: errors and no start mean nothing was heard. */
  started: boolean
  errored: boolean
  finish: (how: ReplySpeechEnd) => void
}

let state: ReplySpeechState = IDLE
let session: Session | null = null
// Bumped for each utterance spoken, so an abandoned one's late end or error event is ignored.
let run = 0
// Chromium can drop an utterance nothing references, and then never fires its end event.
let current: SpeechSynthesisUtterance | null = null
const listeners = new Set<() => void>()
// A sentence that hasn't started by now isn't going to.
const START_TIMEOUT_MS = 8000
let startTimer: ReturnType<typeof setTimeout> | undefined
let endCheck: ReturnType<typeof setTimeout> | undefined

function stopWatching(): void {
  clearTimeout(startTimer)
  clearTimeout(endCheck)
}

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
  stopWatching()
  const ended = session
  session = null
  current = null
  setState(IDLE)
  ended?.finish(how)
}

function speakFrom(index: number): void {
  stopWatching()
  const synth = engine()
  if (!session || !synth || index >= session.chunks.length) {
    endSession(session?.errored && !session.started ? 'failed' : 'finished')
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
  const live = (): boolean => mine === run && state.status === 'speaking'
  const next = (): void => {
    if (live()) {
      speakFrom(index + 1)
    }
  }
  utterance.onstart = () => {
    if (!live() || !session) {
      return
    }
    session.started = true
    clearTimeout(startTimer)
    // The engine can finish without reporting it: check once the sentence should be over, then less often.
    watchForSilentEnd(3000 + (utterance.text.length * 100) / utterance.rate)
  }
  const watchForSilentEnd = (delay: number): void => {
    endCheck = setTimeout(() => {
      if (synth.speaking || synth.pending) {
        watchForSilentEnd(delay * 2)
      } else {
        next()
      }
    }, delay)
  }
  utterance.onend = next
  // A failed piece is skipped rather than ending the reply.
  utterance.onerror = () => {
    if (live() && session) {
      session.errored = true
      next()
    }
  }
  current = utterance
  startTimer = setTimeout(() => {
    if (live()) {
      synth.cancel()
      endSession('failed')
    }
  }, START_TIMEOUT_MS)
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
    session = { key, chunks, index: 0, voice, rate, started: false, errored: false, finish }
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
  stopWatching()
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
