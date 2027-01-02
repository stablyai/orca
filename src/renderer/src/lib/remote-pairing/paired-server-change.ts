import { createListenerSet } from '#shared/collections/listener-set'

const listeners = createListenerSet()

/** Orca Web was paired with another server; whatever was read from the previous one is stale. */
export const onPairedServerChanged = listeners.subscribe
export const notifyPairedServerChanged = listeners.notify
