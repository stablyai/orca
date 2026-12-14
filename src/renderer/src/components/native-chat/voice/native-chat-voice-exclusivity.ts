import { useSyncExternalStore } from 'react'
import type { DictationState } from '../../../../../shared/speech/speech-types'

type ActiveVoiceOwner = {
  owner: symbol
  stop: () => void
}

let activeOwner: ActiveVoiceOwner | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Dictation keeps capturing through its 250 ms stop tail before releasing the microphone. */
export function isDictationHoldingMicrophone(state: DictationState): boolean {
  return state === 'starting' || state === 'listening' || state === 'stopping'
}

/** Ends any other pane's active voice call synchronously before the new pane acquires the mic. */
export function claimActiveVoiceCall(owner: symbol, stop: () => void): void {
  const previous = activeOwner
  activeOwner = { owner, stop }
  if (previous && previous.owner !== owner) {
    try {
      previous.stop()
    } catch {
      // Previous call teardown must not block the replacement from releasing or proceeding.
    }
  }
  notify()
}

export function releaseActiveVoiceCall(owner: symbol): void {
  if (activeOwner?.owner !== owner) {
    return
  }
  activeOwner = null
  notify()
}

export function isAnyVoiceCallActive(): boolean {
  return activeOwner !== null
}

function subscribeActiveVoiceCall(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useAnyVoiceCallActive(): boolean {
  return useSyncExternalStore(subscribeActiveVoiceCall, isAnyVoiceCallActive, () => false)
}
