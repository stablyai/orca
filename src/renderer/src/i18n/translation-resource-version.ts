import { createListenerSet } from '../../../shared/collections/listener-set'

let version = 0
const listeners = createListenerSet()

export function getTranslationResourceVersion(): number {
  return version
}

export function advanceTranslationResourceVersion(): void {
  version += 1
  listeners.notify()
}

export const subscribeTranslationResourceVersion = listeners.subscribe
