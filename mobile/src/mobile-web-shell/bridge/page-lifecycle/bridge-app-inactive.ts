/**
 * Shell to page, a frame: the app is leaving the foreground. iOS sends a page `visibilitychange`
 * only once the app reaches the background, and a swipe-kill from the app switcher can stop it
 * while it is merely inactive, so the page saves what it would save on hide when this arrives.
 * Pages that read it say so in `ready`; older pages never receive one, and older shells never
 * send one, so the page keeps saving on hide alone.
 */
export const BRIDGE_APP_INACTIVE_FRAME = 'appInactive'

const listeners = new Map<() => void, (() => boolean) | undefined>()

/** On leaving the foreground, run the listener if it has work. Pending work also vetoes a reload. */
export function onPageAppInactive(listener: () => void, pending?: () => boolean): () => void {
  listeners.set(listener, pending)
  return () => listeners.delete(listener)
}

export function emitPageAppInactive(): void {
  for (const [listener, pending] of listeners) {
    if (!pending || pending()) {
      listener()
    }
  }
}

// Work waiting for bridge capacity has no request ID for the reload check to see.
export function hasPendingInactiveWork(): boolean {
  for (const pending of listeners.values()) {
    if (pending?.()) {
      return true
    }
  }
  return false
}

// Dictation and restored sends can change a draft without a DOM input event.
const starts = new Set<() => void>()

export function onPendingInactiveWork(listener: () => void): () => void {
  starts.add(listener)
  return () => starts.delete(listener)
}

export function emitPendingInactiveWork(): void {
  for (const listener of starts) {
    listener()
  }
}
