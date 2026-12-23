import type { createMobileLiveVoiceCall, MobileLiveVoiceSnapshot } from './mobile-live-voice-call'

const IDLE: MobileLiveVoiceSnapshot = { state: 'idle', transcripts: [], speaker: false }

/** The one call, outside any chat's view so that switching chats keeps it. */
export const liveVoiceCall: { current: ReturnType<typeof createMobileLiveVoiceCall> | null } = {
  current: null
}

let snapshot = IDLE
const listeners = new Set<() => void>()

export const readLiveVoice = (): MobileLiveVoiceSnapshot => snapshot

export function subscribeLiveVoice(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function showLiveVoice(next = IDLE): void {
  snapshot = next
  listeners.forEach((listener) => listener())
}

export function leaveLiveVoice(): void {
  liveVoiceCall.current?.dispose()
  liveVoiceCall.current = null
  showLiveVoice()
}
