import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '../../window-activity/window-park-visibility'

type VisibilityTarget = { syncHiddenState: () => void }

const targets = new Set<VisibilityTarget>()
let windowHidden = false
let windowHiddenDeadline: number | null = null
// Authoritative native shown state (!minimized && isVisible) from this window's BrowserWindow; null in web/test shells.
let nativeWindowShown: boolean | null = null
let nativeShownAfterWake = false
let wakeRecoveryPending = false
let unsubscribe: (() => void) | null = null
let clearWakeOnIdleVisibilityChange: (() => void) | null = null

export function getWindowHiddenDeadline(): number | null {
  return windowHiddenDeadline
}

export function isWindowHiddenDeadlineExpired(nowMs: number): boolean {
  return windowHiddenDeadline !== null && windowHiddenDeadline <= nowMs
}

function isWindowEffectivelyHidden(): boolean {
  // Authoritative native minimize/hide reclaims GPU memory even on hosts where Chromium keeps visibilityState === 'visible'.
  if (nativeWindowShown === false) {
    return true
  }
  if (getWindowParkVisible()) {
    return false
  }
  // Native shown proof after system wake recovers visible macOS secondary displays whose Chromium visibilityState stayed stale hidden.
  if (nativeShownAfterWake && nativeWindowShown === true) {
    return false
  }
  return true
}

export function trackWindowHiddenDeadline(target: VisibilityTarget, delayMs: number): void {
  targets.add(target)
  if (unsubscribe) {
    return
  }
  clearWakeOnIdleVisibilityChange?.()
  clearWakeOnIdleVisibilityChange = null
  if (getWindowParkVisible()) {
    nativeShownAfterWake = false
  }
  let disposed = false
  let querySeq = 0
  const reconcile = (): void => {
    if (getWindowParkVisible()) {
      nativeShownAfterWake = false
      wakeRecoveryPending = false
    }
    const nextHidden = isWindowEffectivelyHidden()
    if (nextHidden === windowHidden) {
      return
    }
    windowHidden = nextHidden
    windowHiddenDeadline = nextHidden ? Date.now() + delayMs : null
    for (const active of targets) {
      active.syncHiddenState()
    }
  }
  const onVisibilityChange = (): void => {
    nativeShownAfterWake = false
    wakeRecoveryPending = false
    reconcile()
  }
  const ui = typeof window !== 'undefined' ? window.api?.ui : undefined
  const queryNativeShown = (fromWake: boolean): void => {
    if (typeof ui?.isWindowShown !== 'function') {
      return
    }
    if (fromWake) {
      wakeRecoveryPending = true
    }
    const seq = ++querySeq
    void ui
      .isWindowShown()
      .then((shown) => {
        if (disposed || seq !== querySeq) {
          return
        }
        nativeWindowShown = shown
        if (!shown) {
          wakeRecoveryPending = false
          nativeShownAfterWake = false
        } else if (wakeRecoveryPending) {
          wakeRecoveryPending = false
          nativeShownAfterWake = true
        }
        reconcile()
      })
      .catch(() => {})
  }
  const onNativeShownChanged = (shown: boolean): void => {
    querySeq += 1
    nativeWindowShown = shown
    if (shown) {
      if (wakeRecoveryPending) {
        wakeRecoveryPending = false
        nativeShownAfterWake = true
      }
    } else {
      wakeRecoveryPending = false
      nativeShownAfterWake = false
    }
    reconcile()
  }
  windowHidden = isWindowEffectivelyHidden()
  windowHiddenDeadline = windowHidden ? Date.now() + delayMs : null
  const unsubPark = subscribeWindowParkVisibility(reconcile)
  const canListenVisibility =
    typeof document !== 'undefined' && typeof document.addEventListener === 'function'
  if (canListenVisibility) {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  const unsubShown =
    typeof ui?.onWindowShownChanged === 'function'
      ? ui.onWindowShownChanged(onNativeShownChanged)
      : null
  const unsubResume =
    typeof ui?.onSystemResumed === 'function'
      ? ui.onSystemResumed(() => queryNativeShown(true))
      : null
  queryNativeShown(false)
  unsubscribe = () => {
    disposed = true
    unsubPark()
    if (canListenVisibility) {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    unsubShown?.()
    unsubResume?.()
  }
}

export function untrackWindowHiddenDeadline(target: VisibilityTarget): void {
  targets.delete(target)
  if (targets.size > 0 || !unsubscribe) {
    return
  }
  unsubscribe()
  unsubscribe = null
  windowHidden = false
  windowHiddenDeadline = null
  wakeRecoveryPending = false
  // Keep nativeShownAfterWake across temporary 0-canvas gaps (e.g. WebGL context rebuild on a stale-hidden macOS display); clear on next genuine visibilitychange.
  if (nativeShownAfterWake) {
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const clearStale = (): void => {
        nativeShownAfterWake = false
        nativeWindowShown = null
        clearWakeOnIdleVisibilityChange = null
      }
      document.addEventListener('visibilitychange', clearStale, { once: true })
      clearWakeOnIdleVisibilityChange = () => {
        document.removeEventListener('visibilitychange', clearStale)
        clearWakeOnIdleVisibilityChange = null
      }
    }
  } else {
    nativeWindowShown = null
    nativeShownAfterWake = false
  }
}

export function getEarliestHiddenDeadline(deadlines: {
  boxHiddenDeadline: number | null
  occludedDeadline: number | null
  suspendedDeadline: number | null
}): number | null {
  let earliest = windowHiddenDeadline
  for (const d of [
    deadlines.boxHiddenDeadline,
    deadlines.occludedDeadline,
    deadlines.suspendedDeadline
  ]) {
    if (d !== null && (earliest === null || d < earliest)) {
      earliest = d
    }
  }
  return earliest
}

export function invokeBestEffort(callback: (() => void) | undefined): void {
  try {
    callback?.()
  } catch {}
}

export function isTerminalSynchronizedOutputActive(terminalKey: object | undefined): boolean {
  if (!terminalKey || !('modes' in terminalKey)) {
    return false
  }
  const modes = terminalKey.modes
  return Boolean(
    modes &&
    typeof modes === 'object' &&
    'synchronizedOutputMode' in modes &&
    modes.synchronizedOutputMode === true
  )
}
