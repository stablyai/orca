import { useSyncExternalStore } from 'react'
import type { NativeChatCliForkIdentity } from './tab-session-history-switch'

// Kept apart from the run path so menus can show a running fork without loading its preparation code.
const pending = new Map<string, AbortController>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export type NativeChatCliForkPendingIdentity = Pick<
  NativeChatCliForkIdentity,
  'executionHostScope' | 'sessionId'
>

export const nativeChatCliForkPendingKey = (subject: NativeChatCliForkPendingIdentity): string =>
  `${subject.executionHostScope}\0${subject.sessionId}`

export function getNativeChatCliForkPending(key: string): AbortController | undefined {
  return pending.get(key)
}

export function setNativeChatCliForkPending(key: string, controller: AbortController): void {
  pending.set(key, controller)
  changed()
}

/** Clears the entry only while it still belongs to this run. */
export function releaseNativeChatCliForkPending(key: string, controller: AbortController): void {
  if (pending.get(key) === controller) {
    pending.delete(key)
    changed()
  }
}

export function useNativeChatCliForkPending(
  subject: NativeChatCliForkPendingIdentity | null
): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !!subject && pending.has(nativeChatCliForkPendingKey(subject)),
    () => false
  )
}
