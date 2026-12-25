import { createListenerSet } from '../../../../../shared/collections/listener-set'

const pendingOpen = new Set<string>()
const listeners = createListenerSet()

// Keep opens as an external snapshot so requests arriving before subscription survive mount ordering.
export function requestNativeChatResumeOnRestartDialog(key = 'local'): void {
  pendingOpen.add(key)
  listeners.notify()
}

export function consumeNativeChatResumeOnRestartDialogRequest(key = 'local'): void {
  if (!pendingOpen.has(key)) {
    return
  }
  pendingOpen.delete(key)
  listeners.notify()
}

export function getNativeChatResumeOnRestartDialogRequest(key = 'local'): boolean {
  return pendingOpen.values().next().value === key
}

export const subscribeNativeChatResumeOnRestartDialog = listeners.subscribe
