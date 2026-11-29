import { BrowserGuestPriorityIndex } from '../../../shared/browser/guest-lifecycle/browser-guest-priority-index'
import type { SystemMemoryLevel } from '../../memory/system-memory-pressure'

// Chromium's urgent discarding: under critical memory pressure, free the least recently seen
// page hidden at least 10 minutes, one at a time, re-checking every 5 seconds.
export const URGENT_HIDDEN_MS = 10 * 60_000
const PRESSURE_POLL_MS = 5_000
// With memory above the moderate line, pressure can't turn critical in one poll; check rarely.
const RELAXED_POLL_MS = 60_000

/** Pages to free under critical memory pressure, oldest hidden first, behind one absolute check time. */
export function createBrowserPageUrgentDiscard<T>(sources: {
  now: () => number
  memoryLevel: () => SystemMemoryLevel
  /** Memory Saver on, the machine awake and no free request in flight. */
  ready: () => boolean
  dispatch: (pageId: string, entry: T) => void
}) {
  // Keyed by hiddenAt. A page leaves when it is sent, and a refused one stays out until it is hidden again.
  const candidates = new BrowserGuestPriorityIndex<T>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let dueAt = 0
  let lastCheckAt = Number.NEGATIVE_INFINITY
  let pollMs = PRESSURE_POLL_MS
  const clear = (): void => {
    clearTimeout(timer)
    timer = undefined
  }
  const arm = (): void => {
    const next = candidates.peek()
    if (!next || !sources.ready()) {
      clear()
      return
    }
    const at = Math.max(next.key + URGENT_HIDDEN_MS, lastCheckAt + pollMs)
    // Unrelated visibility changes must never push back a check that is already due sooner.
    if (timer && dueAt <= at) {
      return
    }
    clear()
    dueAt = at
    timer = setTimeout(check, Math.max(0, at - sources.now()))
    timer.unref?.()
  }
  const check = (): void => {
    timer = undefined
    const now = sources.now()
    lastCheckAt = now
    const next = candidates.peek()
    if (next && sources.ready() && next.key + URGENT_HIDDEN_MS <= now) {
      const level = sources.memoryLevel()
      pollMs = level === 'none' ? RELAXED_POLL_MS : PRESSURE_POLL_MS
      if (level === 'critical') {
        candidates.pop()
        sources.dispatch(next.pageId, next.entry)
      }
    }
    arm()
  }
  return {
    set: (pageId: string, entry: T, hiddenAt: number): void =>
      candidates.set(pageId, entry, hiddenAt),
    delete: (pageId: string): void => candidates.delete(pageId),
    arm,
    dispose: (): void => {
      clear()
      candidates.clear()
    }
  }
}
