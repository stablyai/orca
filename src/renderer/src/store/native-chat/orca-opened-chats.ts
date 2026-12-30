import { useSyncExternalStore } from 'react'

// Chats this window opened by itself in an empty workspace, until a person first uses one.
const untouched = new Set<string>()
let used: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

export function recordOrcaOpenedChat(sessionId: string): void {
  untouched.add(sessionId)
}

export function isUntouchedOrcaOpenedChat(sessionId: string): boolean {
  return untouched.has(sessionId)
}

/** A draft, attachment, message or picked option makes the chat the person's own for good, even if it is taken back. */
export function touchOrcaOpenedChat(sessionId: string | null): void {
  if (sessionId && untouched.has(sessionId)) {
    markOrcaOpenedChatUsed(sessionId)
  }
}

/** Also takes a chat that an earlier run of the app opened. */
export function markOrcaOpenedChatUsed(sessionId: string): void {
  untouched.delete(sessionId)
  if (!used.has(sessionId)) {
    used = new Set([...used, sessionId])
    listeners.forEach((listener) => listener())
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useUsedOrcaOpenedChats(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => used)
}
