import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'

const EMPTY: readonly string[] = []
const heldByPane = new Map<string, readonly string[]>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps a message typed while the chat's agent is gone; it goes, once, when the agent is back. */
export function holdNativeChatSend(paneKey: string, text: string): void {
  if (text.trim() === '') {
    return
  }
  heldByPane.set(paneKey, [...(heldByPane.get(paneKey) ?? EMPTY), text])
  notify()
}

export function discardNativeChatHeldSends(paneKey: string): void {
  if (heldByPane.delete(paneKey)) {
    notify()
  }
}

function takeNativeChatHeldSends(paneKey: string): readonly string[] {
  const held = heldByPane.get(paneKey) ?? EMPTY
  if (held.length > 0) {
    heldByPane.delete(paneKey)
    notify()
  }
  return held
}

export function useNativeChatHeldSends(paneKey: string): readonly string[] {
  const read = useCallback(() => heldByPane.get(paneKey) ?? EMPTY, [paneKey])
  return useSyncExternalStore(subscribe, read, read)
}

/** Sends the held messages, in order, once the agent is back and the composer can write again. */
export function useDeliverNativeChatHeldSends(
  paneKey: string,
  blocked: boolean,
  send: (retry: { text: string }) => boolean
): void {
  const held = useNativeChatHeldSends(paneKey)
  // A send the composer refused waits for the next block-and-return, so a refusal cannot spin.
  const stalled = useRef(false)
  useEffect(() => {
    if (blocked) {
      stalled.current = false
      return
    }
    if (held.length === 0 || stalled.current) {
      return
    }
    const texts = takeNativeChatHeldSends(paneKey)
    const unsent = texts.filter((text) => !send({ text }))
    if (unsent.length > 0) {
      stalled.current = true
      heldByPane.set(paneKey, unsent)
      notify()
    }
  }, [blocked, held, paneKey, send])
}
