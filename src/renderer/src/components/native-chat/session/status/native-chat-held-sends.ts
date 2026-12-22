import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

const EMPTY: readonly string[] = []
/** A refused send (a session option still being applied) is tried again this much later, not in a loop. */
const REFUSED_RETRY_MS = 2_000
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

/** Puts `text` ahead of whatever waits now, leaving the rest of the queue as the user left it. */
export function holdNativeChatSendFirst(paneKey: string, text: string): void {
  heldByPane.set(paneKey, [text, ...(heldByPane.get(paneKey) ?? EMPTY)])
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
  // A send the composer refused is tried again after a pause or the next block-and-return, so it cannot spin.
  const stalled = useRef(false)
  const [retry, setRetry] = useState(0)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (retryTimer.current) {
        clearTimeout(retryTimer.current)
      }
    },
    []
  )
  useEffect(() => {
    if (blocked) {
      stalled.current = false
      return
    }
    if (held.length === 0 || stalled.current) {
      return
    }
    const texts = takeNativeChatHeldSends(paneKey)
    // In order: once one is refused, the rest wait behind it.
    const refused = texts.findIndex((text) => !send({ text }))
    if (refused === -1) {
      return
    }
    stalled.current = true
    heldByPane.set(paneKey, [...texts.slice(refused), ...(heldByPane.get(paneKey) ?? EMPTY)])
    notify()
    retryTimer.current ??= setTimeout(() => {
      retryTimer.current = null
      stalled.current = false
      setRetry((count) => count + 1)
    }, REFUSED_RETRY_MS)
  }, [blocked, held, paneKey, send, retry])
}
