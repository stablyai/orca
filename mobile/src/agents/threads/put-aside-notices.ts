import type { ThreadPutAsideNotice } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-thread-put-aside'

/** `from`: the session's own path, known only in its document. */
export type PutAsideHere = ThreadPutAsideNotice & { from?: string }

let latest: PutAsideHere | null = null
const listeners = new Set<() => void>()

/** Leaves the message for the screen its own one goes back to. */
export function announceThreadPutAside(notice: Omit<PutAsideHere, 'at'>): true {
  latest = { ...notice, at: Date.now() }
  listeners.forEach((listener) => listener())
  return true
}

/** It has been shown, so no other screen shows it. */
export function takeThreadPutAside(notice: ThreadPutAsideNotice): void {
  if (latest?.at === notice.at) {
    latest = null
    listeners.forEach((listener) => listener())
  }
}

export const latestThreadPutAside = (): PutAsideHere | null => latest

export function onThreadPutAside(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
