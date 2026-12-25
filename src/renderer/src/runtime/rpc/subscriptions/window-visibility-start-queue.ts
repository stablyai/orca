import type { SubscriptionEntry } from './window-visibility-subscription-entry'
import type { WindowVisibilitySubscriptionSpec } from './window-visibility-subscription-parking'

export type WindowVisibilityStartQueue = {
  /** Starts the first now and the rest one per stagger, in order. */
  startAll: (
    starts: readonly (readonly [SubscriptionEntry, WindowVisibilitySubscriptionSpec])[]
  ) => void
  has: (entry: SubscriptionEntry) => boolean
  /** Takes one entry out and leaves the others their turns; false when it had none. */
  remove: (entry: SubscriptionEntry) => boolean
}

/** Spaces out a reveal's restarts, so every host's inventory doesn't land at once. */
export function createWindowVisibilityStartQueue(
  staggerMs: number,
  start: (entry: SubscriptionEntry, spec: WindowVisibilitySubscriptionSpec) => void
): WindowVisibilityStartQueue {
  const queued = new Map<SubscriptionEntry, WindowVisibilitySubscriptionSpec>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const startNext = (): void => {
    timer = null
    const [next] = queued
    if (next) {
      queued.delete(next[0])
      start(...next)
    }
    if (queued.size > 0) {
      timer = setTimeout(startNext, staggerMs)
    }
  }
  return {
    startAll: (starts) => {
      for (const [entry, spec] of starts) {
        queued.set(entry, spec)
      }
      if (timer === null) {
        startNext()
      }
    },
    has: (entry) => queued.has(entry),
    remove: (entry) => {
      const removed = queued.delete(entry)
      if (queued.size === 0 && timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      return removed
    }
  }
}
