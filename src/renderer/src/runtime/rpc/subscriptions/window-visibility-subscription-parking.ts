import {
  getWindowParkVisible,
  subscribeWindowParkVisibility,
  WINDOW_HIDE_PARK_GRACE_MS
} from '@/lib/window-activity/window-park-visibility'
import {
  clearSubscriptionEntryRetry as clearRetry,
  stopSubscriptionEntry,
  createWindowVisibilitySubscriptionEntry,
  widenScopedWakeForRetry,
  unsubscribeSubscriptionEntry as unsubscribeEntry,
  type SubscriptionEntry
} from './window-visibility-subscription-entry'
import {
  createWindowVisibilityWakes,
  type WakeableWindowVisibilitySubscriptionParking
} from './window-visibility-wake-hold'

// Why: resuming re-enumerates every host, so repeated short hides must widen the park delay instead of paying that cost each cycle.
export const WINDOW_VISIBILITY_SUBSCRIPTION_PARK_DELAY_BACKOFF_LIMIT = 8
export const WINDOW_VISIBILITY_SUBSCRIPTION_RETRY_INITIAL_MS = 1_000
const WINDOW_VISIBILITY_SUBSCRIPTION_RETRY_MAX_MS = 30_000
const WINDOW_VISIBILITY_SUBSCRIPTION_RETRY_JITTER_MS = 250

export type WindowVisibilitySubscriptionContext = {
  visibilityGeneration: number
  /** Opened by a wake, not by the user: the host must count neither it nor its end as use. */
  background?: boolean
  wakeWorktreeId?: string
  wakeReplay?: { pending: boolean }
  /** With `background`: when the window was hidden, so the woken inventory announces only news. */
  wakeHiddenSinceMs?: number
  /** Resubscribe host-ended/error streams on backoff. Transport drops are reconnect replay’s responsibility; lost contact alone is no stream end. */
  ended: () => void
}

export type WindowVisibilitySubscriptionSpec = {
  subscribe: (
    isCurrent: () => boolean,
    context: WindowVisibilitySubscriptionContext
  ) => Promise<{ unsubscribe: () => void }>
  onSubscribeError?: (error: unknown) => void
  onUnsubscribeError?: (error: unknown) => void
}

export type WindowVisibilitySubscriptionParkingOptions = {
  getVisibilityResumePriority?: (specIndex: number) => number
  parkDelayMs?: number
  visibilityResumeStaggerMs?: number
  onVisibilityResume?: (args: {
    visibilityGeneration: number
    restartingSpecIndexes: readonly number[]
  }) => void
}

/** Disposes the installation; `restartEnded` skips the backoff for streams that already ended. */
export type WindowVisibilitySubscriptionParking = (() => void) & {
  restartEnded: () => void
}

export function installWindowVisibilitySubscriptionParking(
  specs: readonly WindowVisibilitySubscriptionSpec[],
  options: WindowVisibilitySubscriptionParkingOptions = {}
): WakeableWindowVisibilitySubscriptionParking {
  const parkDelayMs = options.parkDelayMs ?? WINDOW_HIDE_PARK_GRACE_MS
  const maxParkDelayMs = parkDelayMs * WINDOW_VISIBILITY_SUBSCRIPTION_PARK_DELAY_BACKOFF_LIMIT
  let disposed = false
  let effectiveVisible = getWindowParkVisible()
  let visibilityGeneration = effectiveVisible ? 0 : 1
  let parkTimer: ReturnType<typeof setTimeout> | null = null
  let currentParkDelayMs = parkDelayMs
  let hiddenSinceMs: number | null = null
  // A window hidden from the start has no hide event; its mirrors' rows predate this at most.
  const installedAtMs = Date.now()
  const entries = specs.map(createWindowVisibilitySubscriptionEntry)
  const wakes = createWindowVisibilityWakes({
    entries,
    // A shown window's streams are live and park on their own grace once it hides.
    canWake: () => !disposed && !getWindowParkVisible(),
    hiddenSinceMs: () => hiddenSinceMs ?? installedAtMs,
    visibilityGeneration: () => visibilityGeneration,
    isEffectivelyVisible: () => effectiveVisible,
    onVisibilityResume: options.onVisibilityResume,
    start: (index) => startEntry(entries[index], specs[index]),
    stop: (index) => stopEntry(index)
  })

  function scheduleRetry(entry: SubscriptionEntry, spec: WindowVisibilitySubscriptionSpec): void {
    if (disposed || !entry.desired || entry.retryTimer !== null) {
      return
    }
    const exponentialDelay = Math.min(
      WINDOW_VISIBILITY_SUBSCRIPTION_RETRY_INITIAL_MS * 2 ** Math.min(entry.retryAttempt, 5),
      WINDOW_VISIBILITY_SUBSCRIPTION_RETRY_MAX_MS
    )
    const jitter = Math.floor(Math.random() * WINDOW_VISIBILITY_SUBSCRIPTION_RETRY_JITTER_MS)
    entry.retryAttempt += 1
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null
      widenScopedWakeForRetry(entry, entries, options)
      startEntry(entry, spec)
    }, exponentialDelay + jitter)
  }

  function endEntry(
    entry: SubscriptionEntry,
    spec: WindowVisibilitySubscriptionSpec,
    generation: number
  ): void {
    if (disposed || !entry.desired || entry.generation !== generation) {
      return
    }
    // Fence late frames with a new generation and unsubscribe failed streams so reconnect cannot replay both old and replacement subscriptions.
    entry.generation += 1
    unsubscribeEntry(entry, spec)
    const livedMs = entry.establishedAt > 0 ? Date.now() - entry.establishedAt : 0
    entry.establishedAt = 0
    entry.endedStreak =
      livedMs >= WINDOW_VISIBILITY_SUBSCRIPTION_RETRY_MAX_MS ? 0 : entry.endedStreak + 1
    entry.retryAttempt = Math.max(0, entry.endedStreak - 1)
    scheduleRetry(entry, spec)
  }

  function startEntry(entry: SubscriptionEntry, spec: WindowVisibilitySubscriptionSpec): void {
    if (
      disposed ||
      !entry.desired ||
      entry.pending ||
      entry.retryTimer !== null ||
      entry.startTimer !== null ||
      entry.unsubscribe
    ) {
      return
    }
    const generation = entry.generation
    const isCurrent = (): boolean => !disposed && entry.desired && entry.generation === generation
    let subscription: Promise<{ unsubscribe: () => void }>
    try {
      subscription = spec.subscribe(isCurrent, {
        visibilityGeneration: entry.visibilityGeneration,
        background: entry.background,
        ...(entry.wakeReplay ? { wakeReplay: entry.wakeReplay } : {}),
        ...(entry.wakeWorktreeId ? { wakeWorktreeId: entry.wakeWorktreeId } : {}),
        ...(entry.background ? { wakeHiddenSinceMs: entry.wakeHiddenSinceMs } : {}),
        ended: () => endEntry(entry, spec, generation)
      })
    } catch (error) {
      if (isCurrent()) {
        spec.onSubscribeError?.(error)
        scheduleRetry(entry, spec)
      }
      return
    }
    const pending = Promise.resolve(subscription).then(
      (handle) => {
        if (entry.pending !== pending) {
          try {
            handle.unsubscribe()
          } catch (error) {
            spec.onUnsubscribeError?.(error)
          }
          return
        }
        entry.pending = null
        if (isCurrent()) {
          entry.retryAttempt = 0
          entry.establishedAt = Date.now()
          entry.unsubscribe = handle.unsubscribe
          return
        }
        try {
          handle.unsubscribe()
        } catch (error) {
          spec.onUnsubscribeError?.(error)
        }
        if (!disposed && entry.desired) {
          startEntry(entry, spec)
        }
      },
      (error) => {
        if (entry.pending !== pending) {
          return
        }
        entry.pending = null
        if (isCurrent()) {
          spec.onSubscribeError?.(error)
          scheduleRetry(entry, spec)
          return
        }
        if (!disposed && entry.desired) {
          startEntry(entry, spec)
        }
      }
    )
    entry.pending = pending
  }

  const startAll = (isVisibilityResume: boolean): void => {
    // A shown window's streams are the user's again, including ones a wake opened.
    entries.forEach((entry, index) => {
      if (entry.wakeWorktreeId) {
        stopEntry(index)
      }
      entry.wakeReplay = undefined
      entry.background = false
    })
    const restartingSpecIndexes = entries.flatMap((entry, index) => (entry.desired ? [] : [index]))
    if (isVisibilityResume && restartingSpecIndexes.length > 0) {
      options.onVisibilityResume?.({ visibilityGeneration, restartingSpecIndexes })
    }
    for (const index of restartingSpecIndexes) {
      const entry = entries[index]
      entry.visibilityGeneration = visibilityGeneration
      entry.desired = true
    }
    const startOrder = isVisibilityResume
      ? [...restartingSpecIndexes].sort((left, right) => {
          const priority = options.getVisibilityResumePriority
          return (priority?.(left) ?? 0) - (priority?.(right) ?? 0) || left - right
        })
      : restartingSpecIndexes
    const staggerMs = Math.max(0, options.visibilityResumeStaggerMs ?? 0)
    if (!isVisibilityResume || staggerMs === 0) {
      for (const index of startOrder) {
        startEntry(entries[index], specs[index])
      }
      return
    }
    const startNext = (position: number): void => {
      const index = startOrder[position]
      if (index === undefined) {
        return
      }
      const entry = entries[index]
      entry.startTimer = null
      if (disposed || !entry.desired) {
        return
      }
      startEntry(entry, specs[index])
      const nextIndex = startOrder[position + 1]
      if (nextIndex === undefined) {
        return
      }
      const nextEntry = entries[nextIndex]
      nextEntry.startTimer = setTimeout(() => startNext(position + 1), staggerMs)
    }
    startNext(0)
  }
  function stopEntry(index: number): void {
    const entry = entries[index]
    stopSubscriptionEntry(entry, specs[index])
  }
  const stopAll = (keepHeld: boolean): void => {
    entries.forEach((_entry, index) => {
      if (!keepHeld || !wakes.isHeld(index)) {
        stopEntry(index)
      }
    })
  }
  const cancelPark = (): void => {
    if (parkTimer !== null) {
      clearTimeout(parkTimer)
      parkTimer = null
    }
  }
  const reconcileVisibility = (): void => {
    if (getWindowParkVisible()) {
      cancelPark()
      const hiddenMs = hiddenSinceMs === null ? null : Date.now() - hiddenSinceMs
      hiddenSinceMs = null
      if (!effectiveVisible) {
        effectiveVisible = true
        if (hiddenMs !== null) {
          // Why: a park that the user undoes quickly costs more than it saves, so back off until one hide outlasts the ceiling.
          currentParkDelayMs =
            hiddenMs >= maxParkDelayMs
              ? parkDelayMs
              : Math.min(currentParkDelayMs * 2, maxParkDelayMs)
        }
        startAll(visibilityGeneration > 0)
      }
      return
    }
    if (!effectiveVisible || parkTimer !== null) {
      return
    }
    hiddenSinceMs = Date.now()
    parkTimer = setTimeout(() => {
      parkTimer = null
      if (getWindowParkVisible()) {
        reconcileVisibility()
        return
      }
      effectiveVisible = false
      visibilityGeneration += 1
      stopAll(true)
    }, currentParkDelayMs)
  }

  if (effectiveVisible) {
    startAll(false)
  }
  const unsubscribeVisibility = subscribeWindowParkVisibility(reconcileVisibility)

  // Why only retrying entries: a live stream needs nothing when the host answers again.
  const restartEnded = (): void =>
    entries.forEach((entry, index) => {
      if (!disposed && entry.desired && entry.retryTimer !== null) {
        clearRetry(entry)
        widenScopedWakeForRetry(entry, entries, options)
        startEntry(entry, specs[index])
      }
    })
  const dispose = (): void => {
    disposed = true
    cancelPark()
    wakes.clear()
    unsubscribeVisibility()
    effectiveVisible = false
    stopAll(false)
  }
  return Object.assign(dispose, { restartEnded, wakeWhileHidden: wakes.wake })
}
