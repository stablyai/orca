import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'

const LONG_TASK_RECHECK_MS = 3_000
const SCREEN_READER_RECHECK_MS = 2_000
// Chromium adds kScreenReader asynchronously after a focus/UIA event; give detection a short settle window.
const SCREEN_READER_SETTLE_RECHECK_MS = [400, 1_200] as const

let active = false
let screenReader = false
let stopWatching: (() => void) | null = null
const listeners = new Set<() => void>()

type AccessibilitySnapshot = {
  active: boolean
  screenReader: boolean
}

/** Whether Chromium was serving an accessibility tree at the last check. */
export function isChromiumAccessibilityActive(): boolean {
  return active
}

/**
 * Windows UIA clients without a detected screen reader (Grammarly, SayIt, touch keyboard) walk the
 * whole web document synchronously on the browser main thread. Bulk non-editable transcript text
 * stays out of that tree so a long chat cannot turn text-range queries into a main-thread stall.
 * The native preload owns the screen-reader probe; the paired web client keeps its transcript.
 */
export function isUiaBulkTextSuppressed(): boolean {
  return (
    isWindowsUserAgent() &&
    typeof window !== 'undefined' &&
    typeof window.api?.ui?.isScreenReaderAccessibilityActive === 'function' &&
    !screenReader
  )
}

function readAccessibility(): Promise<AccessibilitySnapshot> {
  if (typeof window === 'undefined') {
    return Promise.resolve({ active: false, screenReader: false })
  }
  const ui = window.api?.ui
  const enabled = ui?.isAccessibilitySupportEnabled?.() ?? Promise.resolve(false)
  const reader = ui?.isScreenReaderAccessibilityActive?.() ?? Promise.resolve(false)
  return Promise.all([enabled, reader]).then(([nextActive, nextScreenReader]) => ({
    active: nextActive,
    screenReader: nextScreenReader
  }))
}

function watchAccessibility(read: () => Promise<AccessibilitySnapshot>): () => void {
  let lastReadAt = 0
  let settleTimers: number[] = []
  const check = (): void => {
    void read()
      .then((next) => {
        if (next.active === active && next.screenReader === screenReader) {
          return
        }
        active = next.active
        screenReader = next.screenReader
        for (const listener of listeners) {
          listener()
        }
      })
      .catch(() => {})
  }
  const refresh = (): void => {
    lastReadAt = performance.now()
    check()
  }
  const clearSettleTimers = (): void => {
    for (const timer of settleTimers) {
      window.clearTimeout(timer)
    }
    settleTimers = []
  }
  const scheduleSettleRechecks = (): void => {
    if (!isWindowsUserAgent()) {
      return
    }
    clearSettleTimers()
    settleTimers = SCREEN_READER_SETTLE_RECHECK_MS.map((delay) => window.setTimeout(refresh, delay))
  }
  const refreshAndSettle = (): void => {
    refresh()
    scheduleSettleRechecks()
  }
  // The event can precede the mode switch on macOS. Leave the long-task fallback available.
  const stopChanges = window.api.ui.onAccessibilitySupportChanged?.(refreshAndSettle)
  const longTasks = new PerformanceObserver(() => {
    if ((!active || !screenReader) && performance.now() - lastReadAt >= LONG_TASK_RECHECK_MS) {
      refresh()
    }
  })
  longTasks.observe({ type: 'longtask' })
  // Electron skips accessibility-support-changed when kAXModeComplete is already set, and Chromium
  // adds kScreenReader asynchronously; a visibility-paused poll catches screen-reader transitions.
  const windows = isWindowsUserAgent()
  const stopScreenReaderPolling = windows
    ? installWindowVisibilityInterval({
        run: refresh,
        intervalMs: SCREEN_READER_RECHECK_MS,
        slowWhileUnfocused: true
      })
    : () => {}
  window.addEventListener('focus', refreshAndSettle)
  if (windows) {
    scheduleSettleRechecks()
  } else {
    refresh()
  }
  return () => {
    stopChanges?.()
    longTasks.disconnect()
    stopScreenReaderPolling()
    clearSettleTimers()
    window.removeEventListener('focus', refreshAndSettle)
  }
}

export function subscribeChromiumAccessibility(listener: () => void): () => void {
  listeners.add(listener)
  const canWatch =
    typeof window !== 'undefined' &&
    (typeof window.api?.ui?.isAccessibilitySupportEnabled === 'function' ||
      typeof window.api?.ui?.isScreenReaderAccessibilityActive === 'function')
  if (canWatch) {
    stopWatching ??= watchAccessibility(readAccessibility)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopWatching?.()
      stopWatching = null
    }
  }
}
