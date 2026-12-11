import {
  syncTerminalScrollIntentFromViewport,
  type TerminalScrollIntentTarget
} from './terminal-scroll-intent'

type ScrollIntentSettleOptions = {
  allowBufferShrink?: boolean
  preservePinnedAtBottom?: boolean
  shouldSync?: () => boolean
}

type PendingScrollIntentSettle = {
  options: ScrollIntentSettleOptions
  microtaskScheduled: boolean
  rafId: number | null
  remainingRafs: number
  settleTimer: ReturnType<typeof setTimeout> | null
}

const pendingSettles = new WeakMap<TerminalScrollIntentTarget, PendingScrollIntentSettle>()

function mergeSettleOptions(
  current: ScrollIntentSettleOptions,
  incoming: ScrollIntentSettleOptions
): ScrollIntentSettleOptions {
  return {
    allowBufferShrink: Boolean(current.allowBufferShrink || incoming.allowBufferShrink),
    // Latest gesture owns bottom-pin preservation so an UP->DOWN reversal can re-enter followOutput immediately.
    preservePinnedAtBottom: Boolean(incoming.preservePinnedAtBottom),
    shouldSync: incoming.shouldSync ?? current.shouldSync
  }
}

function cleanupIfIdle(
  terminal: TerminalScrollIntentTarget,
  state: PendingScrollIntentSettle
): void {
  if (
    !state.microtaskScheduled &&
    state.rafId === null &&
    state.settleTimer === null &&
    pendingSettles.get(terminal) === state
  ) {
    pendingSettles.delete(terminal)
  }
}

// Coalesce bursty wheel/scroll settle passes per terminal instead of scheduling 4 callbacks per event (#16137).
export function syncTerminalScrollIntentSoon(
  terminal: TerminalScrollIntentTarget,
  options: ScrollIntentSettleOptions = {}
): void {
  let state = pendingSettles.get(terminal)
  if (!state) {
    state = {
      options: { ...options },
      microtaskScheduled: false,
      rafId: null,
      remainingRafs: 0,
      settleTimer: null
    }
    pendingSettles.set(terminal, state)
  } else {
    state.options = mergeSettleOptions(state.options, options)
  }
  const active = state

  const runSync = (): boolean => {
    if (active.options.shouldSync?.() === false) {
      return false
    }
    syncTerminalScrollIntentFromViewport(terminal, active.options)
    return true
  }

  if (!active.microtaskScheduled) {
    active.microtaskScheduled = true
    queueMicrotask(() => {
      active.microtaskScheduled = false
      runSync()
      cleanupIfIdle(terminal, active)
    })
  }

  active.remainingRafs = 2
  const scheduleNextRaf = (): void => {
    active.rafId = requestAnimationFrame(() => {
      active.rafId = null
      active.remainingRafs = Math.max(0, active.remainingRafs - 1)
      if (!runSync()) {
        active.remainingRafs = 0
        cleanupIfIdle(terminal, active)
        return
      }
      if (active.remainingRafs > 0) {
        scheduleNextRaf()
      } else {
        cleanupIfIdle(terminal, active)
      }
    })
  }
  if (active.rafId === null) {
    scheduleNextRaf()
  }

  // preservePinnedAtBottom only bridges async scrolling; settle from the actual viewport so unconsumed wheel events cannot latch phantom bottom pins.
  if (active.settleTimer !== null) {
    clearTimeout(active.settleTimer)
  }
  active.settleTimer = setTimeout(() => {
    active.settleTimer = null
    active.options.preservePinnedAtBottom = false
    active.remainingRafs = 0
    if (active.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(active.rafId)
      }
      active.rafId = null
    }
    if (active.options.shouldSync?.() !== false) {
      syncTerminalScrollIntentFromViewport(terminal, {
        allowBufferShrink: active.options.allowBufferShrink
      })
    }
    cleanupIfIdle(terminal, active)
  }, 80)
}
