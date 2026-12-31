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

/** For the one screen that shows it; false when it was shown already. `expect` names one change of a thread. */
export function takeThreadPutAside({ expect }: Pick<ThreadPutAsideNotice, 'expect'>): boolean {
  if (latest?.expect !== expect) {
    return false
  }
  latest = null
  listeners.forEach((listener) => listener())
  return true
}

export const latestThreadPutAside = (): PutAsideHere | null => latest

export function onThreadPutAside(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
