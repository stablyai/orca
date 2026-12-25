import { useSyncExternalStore } from 'react'
import type { ExecutionHostScope } from '../../../../../shared/execution-host/execution-host'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

export type NativeChatCliForkPendingIdentity = {
  executionHostScope: ExecutionHostScope
  sessionId: string
}

const pending = new Map<string, AbortController>()
const listeners = createListenerSet()
const keyFor = (subject: NativeChatCliForkPendingIdentity) =>
  `${subject.executionHostScope}\0${subject.sessionId}`

export function isNativeChatCliForkControllerActive(
  subject: NativeChatCliForkPendingIdentity,
  controller: AbortController
): boolean {
  return pending.get(keyFor(subject)) === controller
}

/** Claim the single in-flight CLI fork slot for a chat across tab, menu, and history triggers. */
export function claimNativeChatCliFork(
  subject: NativeChatCliForkPendingIdentity,
  controller: AbortController
): (() => void) | null {
  const key = keyFor(subject)
  if (pending.has(key)) {
    return null
  }
  pending.set(key, controller)
  listeners.notify()
  return () => {
    if (pending.get(key) === controller) {
      pending.delete(key)
      listeners.notify()
    }
  }
}

export function useNativeChatCliForkPending(
  subject: NativeChatCliForkPendingIdentity | null
): boolean {
  return useSyncExternalStore(
    listeners.subscribe,
    () => !!subject && pending.has(keyFor(subject)),
    () => false
  )
}
