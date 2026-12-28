import { captureNativeChatEditDraftDestination } from './native-chat-composer-draft-memory'
import { currentDraftScope } from './native-chat-launch-draft-source'

type PendingReference = {
  scope: string
  active: boolean
  settled: Promise<void>
}

const pending = new Set<PendingReference>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

export function subscribeToConversationReferencePending(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function isConversationReferencePending(scope: string): boolean {
  if (!pending.size) {
    return false
  }
  const key = currentDraftScope(scope)
  return [...pending].some((entry) => entry.active && entry.scope === key)
}

export function beginConversationReference(scope: string) {
  const destination = captureNativeChatEditDraftDestination(scope)
  const done = Promise.withResolvers<void>()
  let moved: string | undefined
  const entry = {
    get scope() {
      return moved ?? destination?.scopeKey ?? currentDraftScope(scope)
    },
    set scope(key: string) {
      moved = key
    },
    active: true,
    settled: done.promise
  }
  pending.add(entry)
  notify()
  return {
    get scope() {
      return entry.scope
    },
    get active() {
      return entry.active && destination?.active !== false
    },
    finish() {
      pending.delete(entry)
      done.resolve()
      notify()
    }
  }
}

export function movePendingConversationReferences(from: string, to: string): void {
  for (const entry of pending) {
    if (entry.scope === from) {
      entry.scope = to
    }
  }
  if (pending.size) {
    notify()
  }
}

export function cancelPendingConversationReferences(matches: (scope: string) => boolean): void {
  for (const entry of pending) {
    if (matches(entry.scope)) {
      entry.active = false
      pending.delete(entry)
    }
  }
  notify()
}

export function pendingConversationReferenceWrites(): Promise<void>[] {
  return [...pending].map((entry) => entry.settled)
}
