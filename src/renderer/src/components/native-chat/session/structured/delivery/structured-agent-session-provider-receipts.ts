import { useCallback, useSyncExternalStore } from 'react'

// Per local chat, the client message ids the provider confirmed it holds, kept across tab switches
// for recent chats. Memory only: a lost or evicted receipt keeps "Sending…" until the echo. A chat on
// screen is never evicted, so a shown label is never taken back. Claude has at most 64 sends in
// flight per chat.
const MAX_RECEIPTS_PER_SESSION = 64
const MAX_SESSIONS = 32
const NONE: ReadonlySet<string> = new Set()
const bySession = new Map<string, ReadonlySet<string>>()
const listeners = new Map<string, Set<() => void>>()

function notify(sessionId: string): void {
  listeners.get(sessionId)?.forEach((listener) => listener())
}

export function noteStructuredAgentSessionProviderReceived(
  sessionId: string,
  clientMessageId: string
): void {
  const held = bySession.get(sessionId) ?? NONE
  if (held.has(clientMessageId)) {
    return
  }
  bySession.delete(sessionId)
  bySession.set(sessionId, new Set([...held, clientMessageId].slice(-MAX_RECEIPTS_PER_SESSION)))
  if (bySession.size > MAX_SESSIONS) {
    const unwatched = [...bySession.keys()].find((id) => !listeners.has(id))
    if (unwatched !== undefined) {
      bySession.delete(unwatched)
    }
  }
  notify(sessionId)
}

function subscribe(sessionId: string, listener: () => void): () => void {
  const set = listeners.get(sessionId) ?? new Set()
  set.add(listener)
  listeners.set(sessionId, set)
  return () => {
    set.delete(listener)
    if (set.size === 0 && listeners.get(sessionId) === set) {
      listeners.delete(sessionId)
    }
  }
}

export function useStructuredAgentSessionProviderReceipts(
  sessionId: string | undefined
): ReadonlySet<string> {
  const subscribeSession = useCallback(
    (listener: () => void) => (sessionId ? subscribe(sessionId, listener) : () => {}),
    [sessionId]
  )
  return useSyncExternalStore(subscribeSession, () =>
    sessionId ? (bySession.get(sessionId) ?? NONE) : NONE
  )
}
