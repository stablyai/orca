import {
  clearDocumentVisibilityProvenStale,
  markDocumentVisibilityProvenStale
} from '@/components/terminal-pane/viewport/visibility/stale-document-visibility'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '../../window-activity/window-park-visibility'

type VisibilityTarget = {
  syncHiddenState: () => void
  isVisibleForRestore?: () => boolean
}

type WindowWakeState = {
  // Authoritative native shown state (!minimized && isVisible) from this window's BrowserWindow; null in web/test shells.
  nativeWindowShown: boolean | null
  // Preserved across 0-canvas rebuilds and native hides until a genuine document visibility transition expires it.
  wakeRecoveryEligible: boolean
  clearWakeOnIdleVisibilityChange: (() => void) | null
}

const targets = new Set<VisibilityTarget>()
const wakeStateByWindow = new WeakMap<object, WindowWakeState>()
const fallbackWindowKey = {}
let windowHidden = false
let windowHiddenDeadline: number | null = null
let activeWindowKey: object | null = null
let unsubscribe: (() => void) | null = null

function getWindowKey(): object {
  return typeof window !== 'undefined' && window ? window : fallbackWindowKey
}

function getWindowWakeState(winKey: object): WindowWakeState {
  let state = wakeStateByWindow.get(winKey)
  if (!state) {
    state = {
      nativeWindowShown: null,
      wakeRecoveryEligible: false,
      clearWakeOnIdleVisibilityChange: null
    }
    wakeStateByWindow.set(winKey, state)
  }
  return state
}

function isDocumentNativelyVisible(): boolean {
  if (typeof document !== 'undefined') {
    return document.visibilityState === 'visible'
  }
  return getWindowParkVisible()
}

export function getWindowHiddenDeadline(): number | null {
  return windowHiddenDeadline
}

export function isWindowHiddenDeadlineExpired(nowMs: number): boolean {
  return windowHiddenDeadline !== null && windowHiddenDeadline <= nowMs
}

function isWindowEffectivelyHidden(state: WindowWakeState): boolean {
  // Authoritative native minimize/hide reclaims GPU memory even on hosts where Chromium keeps visibilityState === 'visible'.
  if (state.nativeWindowShown === false) {
    return true
  }
  if (getWindowParkVisible()) {
    return false
  }
  // Native shown proof after system wake recovers visible macOS secondary displays whose Chromium visibilityState stayed stale hidden.
  if (state.wakeRecoveryEligible && state.nativeWindowShown === true) {
    return false
  }
  return true
}

function syncStaleVisibilityProof(state: WindowWakeState): void {
  if (state.nativeWindowShown === false) {
    clearDocumentVisibilityProvenStale()
  } else if (
    state.wakeRecoveryEligible &&
    state.nativeWindowShown === true &&
    !isDocumentNativelyVisible()
  ) {
    markDocumentVisibilityProvenStale('native-window-wake')
  }
}

function notifyTargets(hidden: boolean): void {
  if (hidden) {
    for (const active of targets) {
      active.syncHiddenState()
    }
    return
  }
  // Restore visible panes synchronously before scheduling deferred restores for invisible prewarmed panes.
  const deferred: VisibilityTarget[] = []
  for (const active of targets) {
    if (active.isVisibleForRestore?.() === false) {
      deferred.push(active)
    } else {
      active.syncHiddenState()
    }
  }
  for (const active of deferred) {
    active.syncHiddenState()
  }
}

export function trackWindowHiddenDeadline(target: VisibilityTarget, delayMs: number): void {
  targets.add(target)
  if (unsubscribe) {
    return
  }
  const winKey = getWindowKey()
  activeWindowKey = winKey
  const state = getWindowWakeState(winKey)
  state.clearWakeOnIdleVisibilityChange?.()
  state.clearWakeOnIdleVisibilityChange = null
  if (isDocumentNativelyVisible()) {
    state.wakeRecoveryEligible = false
  }
  let disposed = false
  let querySeq = 0
  const reconcile = (): void => {
    if (isDocumentNativelyVisible()) {
      state.wakeRecoveryEligible = false
    }
    const nextHidden = isWindowEffectivelyHidden(state)
    const changed = nextHidden !== windowHidden
    if (changed) {
      windowHidden = nextHidden
      windowHiddenDeadline = nextHidden ? Date.now() + delayMs : null
    }
    syncStaleVisibilityProof(state)
    if (!changed) {
      return
    }
    notifyTargets(nextHidden)
  }
  const onVisibilityChange = (): void => {
    state.wakeRecoveryEligible = false
    reconcile()
  }
  const ui = typeof window !== 'undefined' ? window.api?.ui : undefined
  const queryNativeShown = (fromWake: boolean): void => {
    if (fromWake && !isDocumentNativelyVisible()) {
      state.wakeRecoveryEligible = true
    }
    if (typeof ui?.isWindowShown !== 'function') {
      return
    }
    const seq = ++querySeq
    void ui
      .isWindowShown()
      .then((shown) => {
        if (disposed || seq !== querySeq) {
          return
        }
        state.nativeWindowShown = shown
        reconcile()
      })
      .catch(() => {})
  }
  const onNativeShownChanged = (shown: boolean): void => {
    querySeq += 1
    state.nativeWindowShown = shown
    reconcile()
  }
  windowHidden = isWindowEffectivelyHidden(state)
  windowHiddenDeadline = windowHidden ? Date.now() + delayMs : null
  syncStaleVisibilityProof(state)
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
  const winKey = activeWindowKey ?? getWindowKey()
  const state = getWindowWakeState(winKey)
  activeWindowKey = null
  unsubscribe()
  unsubscribe = null
  windowHidden = false
  windowHiddenDeadline = null
  // Keep per-window wake eligibility across temporary 0-canvas gaps (e.g. WebGL context rebuild on a stale-hidden macOS display); clear on next genuine visibilitychange.
  if (state.wakeRecoveryEligible) {
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const clearStale = (): void => {
        state.wakeRecoveryEligible = false
        state.nativeWindowShown = null
        state.clearWakeOnIdleVisibilityChange = null
      }
      document.addEventListener('visibilitychange', clearStale, { once: true })
      state.clearWakeOnIdleVisibilityChange = () => {
        document.removeEventListener('visibilitychange', clearStale)
        state.clearWakeOnIdleVisibilityChange = null
      }
    }
  } else {
    state.nativeWindowShown = null
    state.wakeRecoveryEligible = false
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
