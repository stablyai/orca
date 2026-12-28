import type { SubscriptionEntry } from './window-visibility-subscription-entry'
import type { WindowVisibilitySubscriptionParking } from './window-visibility-subscription-parking'

/** `wakeWhileHidden` resumes only the named parked specs, as background streams, and parks them again after `holdMs`. */
export type WakeableWindowVisibilitySubscriptionParking = WindowVisibilitySubscriptionParking & {
  wakeWhileHidden: WindowVisibilityWakes['wake']
}

/** Wakes of single parked specs while the window is hidden, each held live for a span. */
export type WindowVisibilityWakes = {
  /** Held specs stay live through a park; their hold's end parks them. */
  isHeld: (index: number) => boolean
  wake: (specIndexes: readonly number[], holdMs: number) => void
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
  /** Takes a spec's pending turn in a reveal's staggered restart; false when it has none. */
  takeQueuedStart: (index: number) => boolean
  start: (index: number) => void
  stop: (index: number) => void
}): WindowVisibilityWakes {
  const holds = new Map<number, ReturnType<typeof setTimeout>>()
  const hold = (index: number, holdMs: number): void => {
    clearTimeout(holds.get(index))
    const timer = setTimeout(
      () => {
        holds.delete(index)
        if (!deps.isEffectivelyVisible()) {
          deps.stop(index)
        }
      },
      Math.max(0, holdMs)
    )
    holds.set(index, timer)
  }
  return {
    isHeld: (index) => holds.has(index),
    wake: (specIndexes, holdMs) => {
      if (!deps.canWake()) {
        return
      }
      const woken = specIndexes.filter((index) => deps.entries[index] !== undefined)
      for (const index of woken) {
        hold(index, holdMs)
      }
      const restarting = woken.filter((index) => !deps.entries[index].desired)
      // Why: a park drops the reveal's queue, so a held spec still waiting in it would never start.
      const queued = woken.filter((index) => deps.takeQueuedStart(index))
      // Only these specs resume; every other host's stream stays exactly as parked.
      const visibilityGeneration = deps.visibilityGeneration()
      if (restarting.length > 0) {
        deps.onVisibilityResume?.({ visibilityGeneration, restartingSpecIndexes: restarting })
      }
      for (const index of [...restarting, ...queued]) {
        const entry = deps.entries[index]
        entry.visibilityGeneration = visibilityGeneration
        entry.background = true
        entry.wakeHiddenSinceMs = deps.hiddenSinceMs()
        entry.desired = true
        deps.start(index)
      }
    },
    clear: () => {
      for (const timer of holds.values()) {
        clearTimeout(timer)
      }
      holds.clear()
    }
  }
}
