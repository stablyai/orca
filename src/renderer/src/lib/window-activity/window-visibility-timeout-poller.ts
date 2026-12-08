import { isWindowVisible } from './window-visibility-interval'

export type WindowVisibilityTimeoutPollerTimer = ReturnType<typeof setTimeout>

/** Why a run started: its own timer, the window coming back, an explicit refresh, or install. */
export type WindowVisibilityPollerTrigger = 'timer' | 'visibility' | 'refresh' | 'install'

export function installWindowVisibilityTimeoutPoller(args: {
  run: (context: { trigger: WindowVisibilityPollerTrigger }) => Promise<void> | void
  getDelayMs: () => number | null
  /** With `getDelayMs` null (no timer): whether the window regaining focus still runs once, because
   *  the timer was stopped by a setting (PR auto-refresh off) rather than by the data being settled.
   *  Default: focus only matters while a timer is wanted. */
  refreshOnFocusWhileStopped?: () => boolean
  /** Keep one eligible return while a request runs; the caller decides whether its completion can satisfy it. */
  replayVisibilityWhileInFlight?: () => boolean
  cooldownMs?: number
  /** Also pause timed runs while the window is visible but unfocused (legacy WSL bridge, #53572). */
  pauseWhileBlurred?: () => boolean
  setTimeoutFn?: (callback: () => void, delayMs: number) => WindowVisibilityTimeoutPollerTimer
  clearTimeoutFn?: (handle: WindowVisibilityTimeoutPollerTimer) => void
}): (() => void) & { refresh: () => void; replan: () => void } {
  const setTimeoutFn =
    args.setTimeoutFn ??
    ((callback: () => void, delayMs: number): WindowVisibilityTimeoutPollerTimer =>
      setTimeout(callback, delayMs))
  const clearTimeoutFn =
    args.clearTimeoutFn ??
    ((handle: WindowVisibilityTimeoutPollerTimer): void => clearTimeout(handle))
  let timeoutId: WindowVisibilityTimeoutPollerTimer | null = null
  let disposed = false
  let inFlight = false
  let visibilityPending = false
  let lastRunAt = -Infinity
  let blurPaused = false
  // Why: each bridge wsl.exe leaks a wslhost.exe (#53572); delete with the bridge.
  const pausedForBlur = (): boolean =>
    args.pauseWhileBlurred?.() === true &&
    typeof document !== 'undefined' &&
    typeof document.hasFocus === 'function' &&
    !document.hasFocus()

  const clearScheduledPoll = (): void => {
    if (timeoutId === null) {
      return
    }
    clearTimeoutFn(timeoutId)
    timeoutId = null
  }

  const schedulePoll = (remainingMs?: number): void => {
    clearScheduledPoll()
    if (disposed || !isWindowVisible()) {
      return
    }
    if (pausedForBlur()) {
      blurPaused = true
      return
    }
    blurPaused = false
    const delayMs = args.getDelayMs()
    if (delayMs === null) {
      return
    }
    timeoutId = setTimeoutFn(() => {
      timeoutId = null
      runAndSchedule('timer')
    }, remainingMs ?? delayMs)
  }

  function runAndSchedule(trigger: WindowVisibilityPollerTrigger): void {
    if (disposed || !isWindowVisible()) {
      return
    }
    if (trigger !== 'refresh' && pausedForBlur()) {
      blurPaused = true
      return
    }
    blurPaused = false
    if (inFlight) {
      if (trigger === 'visibility' && args.replayVisibilityWhileInFlight?.()) {
        visibilityPending = true
      }
      return
    }
    const explicitRefresh = trigger === 'refresh'
    const elapsedMs = Date.now() - lastRunAt
    const cooldownRemainingMs = (args.cooldownMs ?? 0) - elapsedMs
    if (cooldownRemainingMs > 0) {
      if (explicitRefresh) {
        clearScheduledPoll()
        timeoutId = setTimeoutFn(() => {
          timeoutId = null
          runAndSchedule('refresh')
        }, cooldownRemainingMs)
      }
      return
    }
    clearScheduledPoll()
    lastRunAt = Date.now()
    inFlight = true
    const finish = (): void => {
      inFlight = false
      if (visibilityPending) {
        visibilityPending = false
        runAndSchedule('visibility')
      } else {
        schedulePoll()
      }
    }
    try {
      void Promise.resolve(args.run({ trigger })).then(finish, finish)
    } catch {
      finish()
    }
  }

  const reconcileVisibility = (): void => {
    if (isWindowVisible()) {
      const delayMs = args.getDelayMs()
      const elapsedMs = Date.now() - lastRunAt
      if (args.cooldownMs && delayMs !== null && elapsedMs < delayMs) {
        if (timeoutId === null && !inFlight) {
          schedulePoll(delayMs - elapsedMs)
        }
        return
      }
      runAndSchedule('visibility')
    } else {
      clearScheduledPoll()
    }
  }
  // Focus without a visibility change (the user switched apps) is the user coming back: run when a
  // timer is wanted, or when only a setting stopped it. The run keeps the cooldown and in-flight
  // guards, and schedules no timer afterwards while the delay stays null.
  // A blur-paused poller resumes on any regained focus, including a return from an embedded webview.
  const resumeAfterBlur = (): boolean => {
    if (!blurPaused || pausedForBlur()) {
      return false
    }
    blurPaused = false
    reconcileVisibility()
    return true
  }
  const reconcileFocus = (): void => {
    if (resumeAfterBlur()) {
      return
    }
    if (args.getDelayMs() !== null || args.refreshOnFocusWhileStopped?.() === true) {
      reconcileVisibility()
    }
  }

  runAndSchedule('install')
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', reconcileFocus)
  }
  if (args.pauseWhileBlurred && typeof document !== 'undefined') {
    document.addEventListener('focusin', resumeAfterBlur)
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', reconcileVisibility)
  }

  const cleanup = (): void => {
    disposed = true
    visibilityPending = false
    clearScheduledPoll()
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('focus', reconcileFocus)
    }
    if (args.pauseWhileBlurred && typeof document !== 'undefined') {
      document.removeEventListener('focusin', resumeAfterBlur)
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', reconcileVisibility)
    }
  }
  return Object.assign(cleanup, {
    refresh: () => runAndSchedule('refresh'),
    // The delay policy changed: arm or disarm the next tick without running anything now.
    replan: () => {
      if (!inFlight) {
        schedulePoll()
      }
    }
  })
}
