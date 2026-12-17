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
  wake: (specIndexes: readonly number[], holdMs: number | 'replay', worktreeId?: string) => void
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
    wake: (specIndexes, holdMs, worktreeId) => {
      if (!deps.canWake()) {
        return
      }
      const woken = specIndexes.filter((index) =>
        holdMs === 'replay' ? holds.has(index) : deps.entries[index] !== undefined
      )
      const promote = woken.some((index) => {
        const scope = deps.entries[index].wakeWorktreeId
        return scope && scope !== worktreeId
      })
      for (const index of woken) {
        if (holdMs !== 'replay') {
          hold(index, holdMs)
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
    clear: () => {
      for (const timer of holds.values()) {
        clearTimeout(timer)
      }
      holds.clear()
    }
  }
}
