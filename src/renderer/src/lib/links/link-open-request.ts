import { cancelPendingEditorLineRevealFrames } from '@/store/slices/editor/focus/editor-focus-reveal'
import { createListenerSet } from '../../../../shared/collections/listener-set'

let lastOrder = 0
let latestRequest = 0
const listeners = createListenerSet()
const recoveryListeners = createListenerSet()
let recoveryRevision = 0

export const subscribeLinkOpenRequests = listeners.subscribe
export const subscribeOpenRecoverySupersession = recoveryListeners.subscribe
export const openRecoveryRevision = (): number => recoveryRevision

export function supersedeOpenRecovery(): void {
  recoveryRevision++
  recoveryListeners.notify()
}

export function isLinkOpenModifier(event: Event): boolean {
  return event instanceof KeyboardEvent && ['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)
}

/** A click's place in line, for a handler that loads before it knows whether it opens anything. */
export function takeLinkOpenOrder(): number {
  return ++lastOrder
}

/**
 * All link surfaces supersede pending opens and line reveals together. A request whose `order` was
 * taken before a newer one began is already superseded and leaves the newer one alone.
 */
export function beginLinkOpenRequest(order: number = takeLinkOpenOrder()): () => boolean {
  if (order < latestRequest) {
    return () => false
  }
  latestRequest = order
  supersedeOpenRecovery()
  cancelPendingEditorLineRevealFrames()
  listeners.notify()
  return () => order === latestRequest
}
