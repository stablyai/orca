const LONG_TASK_RECHECK_MS = 3_000

let active = false
let stopWatching: (() => void) | null = null
const listeners = new Set<() => void>()

/** Whether Chromium was serving an accessibility tree at the last check. */
export function isChromiumAccessibilityActive(): boolean {
  return active
}

function watchAccessibility(read: () => Promise<boolean>): () => void {
  let lastReadAt = 0
  const check = (): void => {
    void read()
      .then((next) => {
        if (next === active) {
          return
        }
        active = next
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
  // The event can precede the mode switch on macOS. Leave the long-task fallback available.
  const stopChanges = window.api.ui.onAccessibilitySupportChanged?.(check)
  const longTasks = new PerformanceObserver(() => {
    if (!active && performance.now() - lastReadAt >= LONG_TASK_RECHECK_MS) {
      refresh()
    }
  })
  longTasks.observe({ type: 'longtask' })
  window.addEventListener('focus', refresh)
  refresh()
  return () => {
    stopChanges?.()
    longTasks.disconnect()
    window.removeEventListener('focus', refresh)
  }
}

export function subscribeChromiumAccessibility(listener: () => void): () => void {
  listeners.add(listener)
  const read = window.api?.ui?.isAccessibilitySupportEnabled
  if (read) {
    stopWatching ??= watchAccessibility(read)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopWatching?.()
      stopWatching = null
    }
  }
}
