import { BrowserGuestPriorityIndex } from '../../../shared/browser/guest-lifecycle/browser-guest-priority-index'
import type { SystemMemoryLevel } from '../../memory/system-memory-pressure'

// Chromium's urgent discarding: under critical memory pressure (or above the soft live-page target),
// free the least recently seen page hidden at least 10 minutes, one per pressure check.
export const URGENT_HIDDEN_MS = 10 * 60_000
const SOFT_MAX_LIVE_PAGES = 64
const SOFT_MAX_LIVE_PAGES_PER_RENDERER = 32

export function createBrowserPageSoftBudget() {
  const liveByRenderer = new Map<number, number>()
  let liveTotal = 0
  const remove = (rendererId: number): void => {
    liveTotal = Math.max(0, liveTotal - 1)
    const next = (liveByRenderer.get(rendererId) ?? 0) - 1
    if (next > 0) {
      liveByRenderer.set(rendererId, next)
    } else {
      liveByRenderer.delete(rendererId)
    }
  }
  return {
    sync: (
      previous: { rendererId: number; visibilityKnown: boolean } | undefined,
      next: { rendererId: number; visibilityKnown: boolean } | undefined
    ): void => {
      if (previous?.visibilityKnown) {
        remove(previous.rendererId)
      }
      if (next?.visibilityKnown) {
        liveTotal += 1
        liveByRenderer.set(next.rendererId, (liveByRenderer.get(next.rendererId) ?? 0) + 1)
      }
    },
    isOver: (rendererId: number): boolean =>
      liveTotal > SOFT_MAX_LIVE_PAGES ||
      (liveByRenderer.get(rendererId) ?? 0) > SOFT_MAX_LIVE_PAGES_PER_RENDERER,
    clear: (): void => {
      liveByRenderer.clear()
      liveTotal = 0
    }
  }
}

/** Pages to free under critical memory pressure or soft live-page caps, oldest hidden first. It owns no timer. */
export function createBrowserPageUrgentDiscard<T>(sources: {
  now: () => number
  memoryLevel: () => SystemMemoryLevel
  isOverSoftBudget?: (entry: T) => boolean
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
        (sources.memoryLevel() !== 'critical' && !sources.isOverSoftBudget?.(next.entry)) ||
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
