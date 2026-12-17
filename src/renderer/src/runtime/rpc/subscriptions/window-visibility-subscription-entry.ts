import type {
  WindowVisibilitySubscriptionSpec,
  WindowVisibilitySubscriptionParkingOptions
} from './window-visibility-subscription-parking'

/** One spec's subscription state inside a parking installation. */
export type SubscriptionEntry = {
  desired: boolean
  generation: number
  visibilityGeneration: number
  /** Started by a wake while hidden; its subscribe and cleanup are background traffic. */
  background: boolean
  wakeWorktreeId?: string
  wakeReplay?: { pending: boolean }
  /** With `background`: when the window was hidden at the wake. */
  wakeHiddenSinceMs: number
  pending: Promise<void> | null
  retryAttempt: number
  /** Consecutive short-lived streams; resets only once one stays up past the retry ceiling. */
  endedStreak: number
  establishedAt: number
  retryTimer: ReturnType<typeof setTimeout> | null
  startTimer: ReturnType<typeof setTimeout> | null
  unsubscribe: (() => void) | null
}

export function createWindowVisibilitySubscriptionEntry(): SubscriptionEntry {
  return {
    desired: false,
    generation: 0,
    visibilityGeneration: 0,
    background: false,
    wakeHiddenSinceMs: 0,
    pending: null,
    retryAttempt: 0,
    endedStreak: 0,
    establishedAt: 0,
    retryTimer: null,
    startTimer: null,
    unsubscribe: null
  }
}

export function clearSubscriptionEntryRetry(entry: SubscriptionEntry): void {
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer)
    entry.retryTimer = null
  }
}

export function clearSubscriptionEntryStart(entry: SubscriptionEntry): void {
  if (entry.startTimer !== null) {
    clearTimeout(entry.startTimer)
    entry.startTimer = null
  }
}

export function unsubscribeSubscriptionEntry(
  entry: SubscriptionEntry,
  spec: WindowVisibilitySubscriptionSpec
): void {
  const unsubscribe = entry.unsubscribe
  entry.unsubscribe = null
  if (!unsubscribe) {
    return
  }
  try {
    unsubscribe()
  } catch (error) {
    spec.onUnsubscribeError?.(error)
  }
}

export function stopSubscriptionEntry(
  entry: SubscriptionEntry,
  spec: WindowVisibilitySubscriptionSpec
): void {
  if (entry.wakeWorktreeId) {
    // A pending scoped handle cleans itself up when it arrives, without delaying promotion.
    entry.pending = null
    entry.wakeWorktreeId = undefined
  }
  entry.wakeReplay = undefined
  entry.desired = false
  entry.generation += 1
  entry.retryAttempt = 0
  clearSubscriptionEntryStart(entry)
  clearSubscriptionEntryRetry(entry)
  unsubscribeSubscriptionEntry(entry, spec)
}

export function widenScopedWakeForRetry(
  entry: SubscriptionEntry,
  entries: readonly SubscriptionEntry[],
  options: WindowVisibilitySubscriptionParkingOptions
): void {
  // The host may still serve a full inventory when the scoped route fails.
  if (entry.wakeWorktreeId) {
    entry.wakeWorktreeId = undefined
    options.onVisibilityResume?.({
      visibilityGeneration: entry.visibilityGeneration,
      restartingSpecIndexes: [entries.indexOf(entry)]
    })
  }
}
