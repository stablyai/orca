import { useEffect, useSyncExternalStore } from 'react'
import { AppState, type NativeEventSubscription } from 'react-native'
import type { ReadAloudEngine } from './read-aloud-contract'

// One reply speaks at a time across the chat; rows come and go as the list scrolls, so the turn lives here.
type Turn = { id: string; engine: ReadAloudEngine; replaced?: true }

let current: Turn | null = null
let leaving: NativeEventSubscription | null = null
const listeners = new Set<() => void>()

function setTurn(turn: Turn | null): void {
  current = turn
  // Watched only while a voice plays: leaving the app stops it.
  if (turn && !leaving) {
    leaving = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        stopReadAloud()
      }
    })
  } else if (!turn && leaving) {
    leaving.remove()
    leaving = null
  }
  listeners.forEach((listener) => listener())
}

export function subscribeReadAloud(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function readAloudPlayingId(): string | null {
  return current?.id ?? null
}

export function stopReadAloud(): void {
  const turn = current
  if (turn) {
    setTurn(null)
    turn.engine.stop()
  }
}

/** Speaks `text` as reply `id`; answers whether it finished, failed, was stopped, or was taken over. */
export async function playReadAloud(
  engine: ReadAloudEngine,
  id: string,
  text: string
): Promise<'ended' | 'failed' | 'stopped' | 'replaced'> {
  if (current) {
    current.replaced = true
  }
  stopReadAloud()
  const turn: Turn = { id, engine }
  setTurn(turn)
  let failed = false
  try {
    await engine.speak(text)
  } catch {
    failed = true
  }
  if (current === turn) {
    setTurn(null)
    return failed ? 'failed' : 'ended'
  }
  // Marked on the turn: what replaced it may already have finished.
  return turn.replaced || current ? 'replaced' : 'stopped'
}

export function toggleReadAloud(engine: ReadAloudEngine, id: string, text: string): void {
  if (current?.id === id) {
    stopReadAloud()
    return
  }
  void playReadAloud(engine, id, text)
}

export function useReadAloudSpeaking(id: string): boolean {
  return useSyncExternalStore(subscribeReadAloud, () => current?.id === id)
}

/** Stops the voice when the chat changes or closes. */
export function useStopReadAloudWithChat(scopeKey: string): void {
  useEffect(() => stopReadAloud, [scopeKey])
}
