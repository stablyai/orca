import {
  isNativeWakeWindowShown,
  isWindowNativelyHidden,
  queryNativeWindowShown,
  registerStaleDocumentVisibilityRecovery
} from '@/components/terminal-pane/viewport/visibility/stale-document-visibility'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '../../window-activity/window-park-visibility'

type VisibilityTarget = {
  syncHiddenState: () => void
  isVisibleForRestore?: () => boolean
}

const targets = new Set<VisibilityTarget>()
let windowHidden = false
let windowHiddenDeadline: number | null = null
let unsubscribe: (() => void) | null = null

export function getWindowHiddenDeadline(): number | null {
  return windowHiddenDeadline
}

export function isWindowHiddenDeadlineExpired(nowMs: number): boolean {
  return windowHiddenDeadline !== null && windowHiddenDeadline <= nowMs
}

function isWindowEffectivelyHidden(): boolean {
  // Authoritative native minimize/hide reclaims GPU memory even on hosts where Chromium keeps visibilityState === 'visible'.
  if (isWindowNativelyHidden()) {
    return true
  }
  if (getWindowParkVisible()) {
    return false
  }
  // Native shown proof after system wake recovers visible macOS secondary displays whose Chromium visibilityState stayed stale hidden.
  return !isNativeWakeWindowShown()
}

function notifyTargets(hidden: boolean): void {
  if (hidden) {
    for (const active of targets) {
      active.syncHiddenState()
    }
    return
  }
  // Restore actually-visible panes synchronously before scheduling deferred restores for invisible/prewarmed panes.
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
  const reconcile = (): void => {
    const nextHidden = isWindowEffectivelyHidden()
    if (nextHidden === windowHidden) {
      return
    }
    windowHidden = nextHidden
    windowHiddenDeadline = nextHidden ? Date.now() + delayMs : null
    notifyTargets(nextHidden)
  }
  // Register stale-visibility/native-shown recovery BEFORE park visibility so visibilitychange expires wake eligibility first.
  const unsubStale = registerStaleDocumentVisibilityRecovery(reconcile)
  const unsubPark = subscribeWindowParkVisibility(reconcile)
  windowHidden = isWindowEffectivelyHidden()
  windowHiddenDeadline = windowHidden ? Date.now() + delayMs : null
  // Requery native shown state on canvas reattachment so 0-canvas gaps never inherit stale state.
  queryNativeWindowShown(false)
  unsubscribe = () => {
    unsubPark()
    unsubStale()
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
