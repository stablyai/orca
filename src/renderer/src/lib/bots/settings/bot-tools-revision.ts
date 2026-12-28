import { createListenerSet } from '../../../../../shared/collections/listener-set'

let sequence = 0
// Bumped by every change from this window, so the Tools section, Connectors and chat cards read again.
let revision = 0
const listeners = createListenerSet()

export function nextToolsRevision(): number {
  sequence += 1
  return sequence
}

export function toolsRevision(): number {
  return revision
}

/** Tells every reader to look again; `changed` also drops what was read before. */
export function notifyToolReaders(): void {
  listeners.notify()
}

export function changed(): void {
  revision = nextToolsRevision()
  notifyToolReaders()
}

export function retryBotToolCheck(): void {
  changed()
}

export const subscribe = listeners.subscribe
