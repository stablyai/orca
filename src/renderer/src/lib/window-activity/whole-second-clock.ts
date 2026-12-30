import { isWindowVisible } from './window-visibility-interval'

const SECOND_MS = 1_000
// Clocks whose seconds fill within one step change together, so any number of them wakes ten times a second at most.
const STEP_MS = 100

/** Listeners by where in the wall clock's second their own second fills, rounded up to a step. */
const listenersByPhase = new Map<number, Set<() => void>>()
let timer: ReturnType<typeof setTimeout> | undefined
/** Every second that filled up to here was announced. */
let announcedAt = 0

function intoSecond(at: number, phase: number): number {
  return (((at - phase) % SECOND_MS) + SECOND_MS) % SECOND_MS
}

function announce(): void {
  clearTimeout(timer)
  if (!isWindowVisible()) {
    return
  }
  const now = Date.now()
  const since = now - announcedAt
  announcedAt = now
  const due: Set<() => void>[] = []
  let wait = SECOND_MS
  for (const [phase, listeners] of listenersByPhase) {
    const into = intoSecond(now, phase)
    wait = Math.min(wait, SECOND_MS - into)
    // Below zero, the computer's clock was set back.
    if (since < 0 || into < since) {
      due.push(listeners)
    }
  }
  timer = setTimeout(announce, wait)
  due.forEach((listeners) => listeners.forEach((notify) => notify()))
}

function onVisibilityChange(): void {
  announcedAt = -Infinity
  announce()
}

/** Notifies as each second since `startedAt` fills. All clocks share one timer, stopped while the window is hidden. */
export function subscribeWholeSeconds(startedAt: number, notify: () => void): () => void {
  const phase = (Math.ceil(intoSecond(startedAt, 0) / STEP_MS) * STEP_MS) % SECOND_MS
  if (listenersByPhase.size === 0) {
    announcedAt = Date.now()
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  let listeners = listenersByPhase.get(phase)
  if (!listeners) {
    listeners = new Set()
    listenersByPhase.set(phase, listeners)
    announce()
  }
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
    if (listeners.size === 0 && listenersByPhase.get(phase) === listeners) {
      listenersByPhase.delete(phase)
    }
    if (listenersByPhase.size === 0) {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }
}
