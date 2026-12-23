// Tracks per-window native shown state and stale Chromium visibility overrides across macOS sleep/wake,
// native minimizes where Chromium stays 'visible', DOM-only panes, and 0-canvas WebGL rebuild gaps.

import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import {
  armIdleVisibilityClear,
  clearIdleVisibilityCleanup,
  getWindowVisibilityState,
  invalidateInFlightQueries,
  isDocumentHidden,
  isStaleOverrideActive,
  isWindowEffectivelyVisible,
  notifyRecoveryListeners,
  type StaleVisibilityRecoveryEvent,
  type StaleVisibilityRecoveryListener,
  type StaleVisibilityRecoveryReason,
  type WindowVisibilityState
} from './stale-document-visibility-state'

export type { StaleVisibilityRecoveryEvent, StaleVisibilityRecoveryReason }

export const isWindowNativelyHidden = (): boolean =>
  getWindowVisibilityState().nativeWindowShown === false

export const isNativeWakeWindowShown = (): boolean => {
  const state = getWindowVisibilityState()
  return state.wakeProvenStale && state.nativeWindowShown === true
}

export const isDocumentVisibilityProvenStale = (): boolean =>
  isStaleOverrideActive(getWindowVisibilityState())

function applyNativeShown(state: WindowVisibilityState, shown: boolean): void {
  const prevVisible = isWindowEffectivelyVisible(state)
  const prevStale = isStaleOverrideActive(state)
  const prevWakeShown = state.wakeProvenStale && state.nativeWindowShown === true
  const wakeGeneration = state.pendingWakeGeneration
  state.nativeWindowShown = shown
  if (shown && wakeGeneration !== null) {
    state.pendingWakeGeneration = null
    state.wakeProvenStale = isDocumentHidden() || typeof document === 'undefined'
  }
  const nextStale = isStaleOverrideActive(state)
  const nextVisible = isWindowEffectivelyVisible(state)
  const nextWakeShown = state.wakeProvenStale && shown
  const wake = shown && (wakeGeneration !== null || nextWakeShown)
  const reason = wake
    ? 'native-window-wake'
    : shown
      ? 'native-window-shown'
      : 'native-window-hidden'
  if (wake && !prevStale && nextStale) {
    recordTerminalFreezeBreadcrumb('stale-visibility-latch', {
      reason,
      recoveryListenerCount: state.listeners.size
    })
  }
  if (
    nextVisible !== prevVisible ||
    nextStale !== prevStale ||
    nextWakeShown !== prevWakeShown ||
    (shown && wakeGeneration !== null)
  ) {
    notifyRecoveryListeners(state, {
      stale: nextStale,
      visible: nextVisible,
      reason,
      ...(wake ? { resumeGeneration: wakeGeneration ?? state.resumeGeneration } : {}),
      transitionedVisible: !prevVisible && nextVisible
    })
  }
}

/** A pending wake survives a canvas rebuild, but only a fresh native reply or show event can prove it. */
export function queryNativeWindowShown(fromWake = false, wakeResumeGen?: number): void {
  const state = getWindowVisibilityState()
  const isWindowShown = typeof window !== 'undefined' ? window.api?.ui?.isWindowShown : undefined
  if (typeof isWindowShown !== 'function') {
    return
  }
  const wakeGeneration = fromWake
    ? (wakeResumeGen ?? state.resumeGeneration)
    : state.pendingWakeGeneration
  if (
    state.inFlightQueryGen === state.queryGeneration &&
    state.pendingWakeGeneration === wakeGeneration
  ) {
    return
  }
  const gen = ++state.queryGeneration
  state.inFlightQueryGen = gen
  state.pendingWakeGeneration = wakeGeneration
  const query = async (): Promise<void> => {
    let shown: boolean
    try {
      shown = await isWindowShown()
    } catch {
      if (gen === state.queryGeneration) {
        state.inFlightQueryGen = null
        state.pendingWakeGeneration = null
      }
      return
    }
    if (gen === state.queryGeneration) {
      state.inFlightQueryGen = null
      applyNativeShown(state, shown)
    }
  }
  void query()
}

function clearVisibilityProof(state: WindowVisibilityState): void {
  invalidateInFlightQueries(state)
  state.pendingWakeGeneration = null
  state.wakeProvenStale = false
  state.userProvenStale = false
}

/** Shares native wake or input proof that Chromium's hidden state is stale, notifying PTY delivery, snapshot restore, and wake recovery subscribers. */
export function markDocumentVisibilityProvenStale(
  reason: 'user-input' | 'native-window-wake' = 'native-window-wake'
): boolean {
  const state = getWindowVisibilityState()
  if (!isDocumentHidden()) {
    return false
  }
  const wasActive = isStaleOverrideActive(state)
  if (reason === 'user-input') {
    state.userProvenStale = true
  } else {
    state.wakeProvenStale = true
  }
  if (!state.listenersInstalled) {
    armIdleVisibilityClear(state, () => {
      clearVisibilityProof(state)
    })
  }
  if (state.nativeWindowShown === false) {
    // Remember user-proven staleness across focus arriving before main's show IPC, but stay gated until show is confirmed.
    queryNativeWindowShown(reason === 'native-window-wake')
    return false
  }
  if (wasActive || !isStaleOverrideActive(state)) {
    return false
  }
  recordTerminalFreezeBreadcrumb('stale-visibility-latch', {
    reason,
    recoveryListenerCount: state.listeners.size
  })
  if (reason === 'user-input') {
    console.warn(
      '[terminal] user input arrived while document.visibilityState is hidden — treating occlusion state as stale and re-syncing terminal delivery',
      { recoveryListenerCount: state.listeners.size }
    )
  }
  notifyRecoveryListeners(state, { stale: true, visible: true, reason, transitionedVisible: true })
  return true
}

/** Clears stale-visibility proof (used by explicit reset/test teardown). */
export function clearDocumentVisibilityProvenStale(): boolean {
  const state = getWindowVisibilityState()
  if (!state.userProvenStale && !state.wakeProvenStale && state.pendingWakeGeneration === null) {
    return false
  }
  const wasActive = isStaleOverrideActive(state)
  clearVisibilityProof(state)
  if (!state.listenersInstalled) {
    state.nativeWindowShown = null
  }
  clearIdleVisibilityCleanup(state)
  if (wasActive) {
    notifyRecoveryListeners(state, {
      stale: false,
      visible: isWindowEffectivelyVisible(state),
      reason: 'native-window-hidden',
      transitionedVisible: false
    })
  }
  return true
}

function deliverVisibleWake(state: WindowVisibilityState, resumeGeneration: number): void {
  state.pendingWakeGeneration = null
  notifyRecoveryListeners(state, {
    stale: false,
    visible: true,
    reason: 'native-window-wake',
    resumeGeneration,
    transitionedVisible: false
  })
}

function installGlobalListeners(state: WindowVisibilityState): void {
  if (state.listenersInstalled) {
    return
  }
  clearIdleVisibilityCleanup(state)
  state.listenersInstalled = true
  const onUserInteraction = (): void => {
    markDocumentVisibilityProvenStale('user-input')
  }
  const onDocumentVisibilityChange = (): void => {
    const pendingWake = state.pendingWakeGeneration
    const hadProof = state.wakeProvenStale || state.userProvenStale
    const wasActive = isStaleOverrideActive(state)
    clearVisibilityProof(state)
    recordTerminalFreezeBreadcrumb('visibilitychange', {
      state: typeof document !== 'undefined' ? document.visibilityState : 'visible',
      clearedStaleOverride: wasActive
    })
    // A real reveal supersedes the query, but the OS resume still needs its atlas sweep.
    if (pendingWake !== null && !isDocumentHidden()) {
      if (state.nativeWindowShown !== false) {
        deliverVisibleWake(state, pendingWake)
        return
      }
      state.pendingWakeGeneration = pendingWake
    }
    if (hadProof) {
      notifyRecoveryListeners(state, {
        stale: false,
        visible: isWindowEffectivelyVisible(state),
        reason: 'document-visibilitychange',
        transitionedVisible: false
      })
    }
  }
  const onNativeShownChanged = (shown: boolean): void => {
    invalidateInFlightQueries(state)
    applyNativeShown(state, shown)
  }
  const onSystemResumed = (): void => {
    const resumeGen = ++state.resumeGeneration
    if (
      typeof document === 'undefined' ||
      isDocumentHidden() ||
      state.nativeWindowShown === false
    ) {
      if (typeof window !== 'undefined' && typeof window.api?.ui?.isWindowShown === 'function') {
        queryNativeWindowShown(true, resumeGen)
        return
      }
      if (state.nativeWindowShown !== false && isStaleOverrideActive(state)) {
        notifyRecoveryListeners(state, {
          stale: true,
          visible: true,
          reason: 'native-window-wake',
          resumeGeneration: resumeGen,
          transitionedVisible: false
        })
      }
      return
    }
    deliverVisibleWake(state, resumeGen)
  }
  const doc =
    typeof document !== 'undefined' && typeof document.addEventListener === 'function'
      ? document
      : null
  const win =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : null
  doc?.addEventListener('keydown', onUserInteraction, { capture: true, passive: true })
  doc?.addEventListener('pointerdown', onUserInteraction, { capture: true, passive: true })
  doc?.addEventListener('visibilitychange', onDocumentVisibilityChange)
  win?.addEventListener('focus', onUserInteraction)
  const ui = typeof window !== 'undefined' ? window.api?.ui : undefined
  const unsubShown = ui?.onWindowShownChanged?.(onNativeShownChanged) ?? null
  const unsubResume = ui?.onSystemResumed?.(onSystemResumed) ?? null
  queryNativeWindowShown(false)

  state.cleanupListeners = () => {
    doc?.removeEventListener('keydown', onUserInteraction, { capture: true })
    doc?.removeEventListener('pointerdown', onUserInteraction, { capture: true })
    doc?.removeEventListener('visibilitychange', onDocumentVisibilityChange)
    win?.removeEventListener('focus', onUserInteraction)
    unsubShown?.()
    unsubResume?.()
  }
}

function removeGlobalListeners(state: WindowVisibilityState): void {
  if (!state.listenersInstalled) {
    return
  }
  invalidateInFlightQueries(state)
  state.listenersInstalled = false
  state.cleanupListeners?.()
  state.cleanupListeners = null
  clearIdleVisibilityCleanup(state)
  if (state.wakeProvenStale || state.userProvenStale || state.pendingWakeGeneration !== null) {
    armIdleVisibilityClear(state, () => {
      clearVisibilityProof(state)
      state.nativeWindowShown = null
    })
  } else {
    state.nativeWindowShown = null
  }
}

// Reuse each pane’s visibilitychange recovery for gate resync, native minimize/restore, and hidden-output restore.
export function registerStaleDocumentVisibilityRecovery(
  listener: StaleVisibilityRecoveryListener
): () => void {
  const state = getWindowVisibilityState()
  installGlobalListeners(state)
  state.listeners.add(listener)
  return () => {
    state.listeners.delete(listener)
    if (state.listeners.size === 0) {
      removeGlobalListeners(state)
    }
  }
}
