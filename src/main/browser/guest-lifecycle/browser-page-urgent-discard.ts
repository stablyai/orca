import { BrowserGuestPriorityIndex } from '../../../shared/browser/guest-lifecycle/browser-guest-priority-index'
import type { SystemMemoryLevel } from '../../memory/system-memory-pressure'

// Chromium's urgent discarding: under critical memory pressure, free the least recently seen page
// hidden at least 10 minutes, one per pressure check.
export const URGENT_HIDDEN_MS = 10 * 60_000

/** Pages to free under critical memory pressure, oldest hidden first. It owns no timer. */
export function createBrowserPageUrgentDiscard<T>(sources: {
  now: () => number
  memoryLevel: () => SystemMemoryLevel
  /** Memory Saver on, the machine awake and no free request in flight. */
  ready: () => boolean
  dispatch: (pageId: string, entry: T) => void
}) {
  // Keyed by hiddenAt. A page leaves when it is sent, and a refused one stays out until it is hidden again.
  const candidates = new BrowserGuestPriorityIndex<T>()
  return {
    set: (pageId: string, entry: T, hiddenAt: number): void =>
      candidates.set(pageId, entry, hiddenAt),
    delete: (pageId: string): void => candidates.delete(pageId),
    /** Runs on the app's existing memory sample tick; frees at most one page per call. */
    sample: (): void => {
      const next = candidates.peek()
      // The clock is read last: reading it keeps its heartbeat awake, which healthy memory must not.
      if (
        !next ||
        !sources.ready() ||
        sources.memoryLevel() !== 'critical' ||
        next.key + URGENT_HIDDEN_MS > sources.now()
      ) {
        return
      }
      candidates.pop()
      sources.dispatch(next.pageId, next.entry)
    },
    dispose: (): void => candidates.clear()
  }
}
