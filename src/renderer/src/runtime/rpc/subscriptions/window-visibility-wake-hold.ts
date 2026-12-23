import type { SubscriptionEntry } from './window-visibility-subscription-entry'
import type { WindowVisibilitySubscriptionParking } from './window-visibility-subscription-parking'

/** `wakeWhileHidden` resumes only the named parked specs, as background streams, with bounded catch-up for a silent scope. */
export type WakeableWindowVisibilitySubscriptionParking = WindowVisibilitySubscriptionParking & {
  wakeWhileHidden: WindowVisibilityWakes['wake']
}

/** Wakes of single parked specs while the window is hidden, each held live for a span. */
export type WindowVisibilityWakes = {
  /** Held specs stay live through a park; their hold's end parks them. */
  isHeld: (index: number) => boolean
  wake: (
    specIndexes: readonly number[],
    holdMs: number | 'replay' | 'fallback',
    worktreeId?: string,
    needsFallback?: () => boolean
  ) => void
  widenForRetry: (entry: SubscriptionEntry) => void
  clear: () => void
}

export function createWindowVisibilityWakes(deps: {
  entries: readonly SubscriptionEntry[]
  canWake: () => boolean
  hiddenSinceMs: () => number
  visibilityGeneration: () => number
  /** Whether the window is shown, or still inside its hide grace with every stream live. */
  isEffectivelyVisible: () => boolean
  onVisibilityResume?: (args: {
    visibilityGeneration: number
    restartingSpecIndexes: readonly number[]
  }) => void
  start: (index: number) => void
  stop: (index: number) => void
}): WindowVisibilityWakes {
  const holds = new Map<number, ReturnType<typeof setTimeout>>()
  const fallbacks = new Map<
    number,
    { timer: ReturnType<typeof setTimeout>; promoted: () => void }
  >()
  const clearFallback = (index: number): void => {
    clearTimeout(fallbacks.get(index)?.timer)
    fallbacks.delete(index)
  }
  const hold = (
    index: number,
    holdMs: number,
    worktreeId?: string,
    needsFallback?: () => boolean
  ): void => {
    clearTimeout(holds.get(index))
    const deadline = performance.now() + holdMs
    let fallbackDeadline = 0
    const park = (): void => {
      holds.delete(index)
      if (!deps.isEffectivelyVisible()) {
        deps.stop(index)
      }
    }
    holds.set(
      index,
      setTimeout(() => {
        clearFallback(index)
        // Only the first unanswered promotion can outlive the hold, by at most half an interval.
        const remaining = fallbackDeadline - performance.now()
        if (remaining > 0 && deps.entries[index].background && needsFallback?.()) {
          holds.set(index, setTimeout(park, remaining))
        } else {
          park()
        }
      }, holdMs)
    )
    if (worktreeId && needsFallback) {
      const timer = setTimeout(() => {
        if (deps.entries[index].wakeWorktreeId === worktreeId && needsFallback()) {
          wakes.wake([index], 'fallback')
        } else {
          clearFallback(index)
        }
      }, holdMs / 2)
      fallbacks.set(index, {
        timer,
        promoted: () => {
          if (needsFallback()) {
            fallbackDeadline = Math.min(performance.now() + holdMs, deadline + holdMs / 2)
          }
        }
      })
    }
  }
  const wakes: WindowVisibilityWakes = {
    isHeld: (index) => holds.has(index),
    wake: (specIndexes, holdMs, worktreeId, needsFallback) => {
      if (!deps.canWake()) {
        return
      }
      const woken = specIndexes.filter((index) =>
        typeof holdMs === 'number' ? deps.entries[index] !== undefined : holds.has(index)
      )
      const promote = woken.some((index) => {
        const scope = deps.entries[index].wakeWorktreeId
        return scope && scope !== worktreeId
      })
      for (const index of woken) {
        if (holdMs === 'fallback') {
          fallbacks.get(index)?.promoted()
        }
        clearFallback(index)
        if (typeof holdMs === 'number') {
          hold(index, holdMs, promote ? undefined : worktreeId, needsFallback)
        }
        if (promote && deps.entries[index].wakeWorktreeId) {
          deps.stop(index)
        }
      }
      const restarting = woken.filter((index) => !deps.entries[index].desired)
      if (restarting.length === 0) {
        return
      }
      // Only these specs resume; every other host's stream stays exactly as parked.
      const visibilityGeneration = deps.visibilityGeneration()
      if (promote || !worktreeId) {
        deps.onVisibilityResume?.({ visibilityGeneration, restartingSpecIndexes: restarting })
      }
      for (const index of restarting) {
        const entry = deps.entries[index]
        entry.visibilityGeneration = visibilityGeneration
        entry.background = true
        entry.wakeReplay = holdMs === 'replay' ? { pending: true } : undefined
        entry.wakeWorktreeId = promote ? undefined : worktreeId
        entry.wakeHiddenSinceMs = deps.hiddenSinceMs()
        entry.desired = true
        deps.start(index)
      }
    },
    widenForRetry: (entry) => {
      if (entry.wakeWorktreeId) {
        const index = deps.entries.indexOf(entry)
        fallbacks.get(index)?.promoted()
        clearFallback(index)
        entry.wakeWorktreeId = undefined
        deps.onVisibilityResume?.({
          visibilityGeneration: entry.visibilityGeneration,
          restartingSpecIndexes: [index]
        })
      }
    },
    clear: () => {
      for (const timer of holds.values()) {
        clearTimeout(timer)
      }
      holds.clear()
      for (const { timer } of fallbacks.values()) {
        clearTimeout(timer)
      }
      fallbacks.clear()
    }
  }
  return wakes
}
