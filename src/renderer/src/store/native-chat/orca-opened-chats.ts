import { useSyncExternalStore } from 'react'

// Chats this window opened by itself in an empty workspace, until a person first uses one.
const untouched = new Set<string>()
let used: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
let channel: BroadcastChannel | null = null

function openChannel(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('orca-opened-chat-used')
    channel.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      if (typeof data === 'string') {
        markOrcaOpenedChatUsed(data)
      }
    })
  }
  return channel
}

export function recordOrcaOpenedChat(sessionId: string): void {
  openChannel()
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

/** For a use that no draft or host status carries to the window that opened the chat. */
export function reportOrcaOpenedChatUsed(sessionId: string | null): void {
  if (sessionId && !used.has(sessionId)) {
    markOrcaOpenedChatUsed(sessionId)
    openChannel()?.postMessage(sessionId)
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
  openChannel()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useUsedOrcaOpenedChats(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => used)
}
