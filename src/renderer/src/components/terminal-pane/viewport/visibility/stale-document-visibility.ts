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
  return state.wakeRecoveryEligible && state.nativeWindowShown === true
}

export const isDocumentVisibilityProvenStale = (): boolean =>
  isStaleOverrideActive(getWindowVisibilityState())

function applyNativeShown(
  state: WindowVisibilityState,
  shown: boolean,
  fromWakeQuery: boolean,
  wakeResumeGen: number | null
): void {
  const prevVisible = isWindowEffectivelyVisible(state)
  const prevStale = isStaleOverrideActive(state)
  const prevWakeShown = state.wakeRecoveryEligible && state.nativeWindowShown === true
  state.nativeWindowShown = shown
  const nextStale = isStaleOverrideActive(state)
  const nextVisible = isWindowEffectivelyVisible(state)
  const nextWakeShown = state.wakeRecoveryEligible && state.nativeWindowShown === true
  const transitionedVisible = !prevVisible && nextVisible

  let reason: StaleVisibilityRecoveryReason = shown ? 'native-window-shown' : 'native-window-hidden'
  if (
    shown &&
    state.wakeRecoveryEligible &&
    (isDocumentHidden() || typeof document === 'undefined')
  ) {
    reason = 'native-window-wake'
    if (!prevStale && nextStale) {
      recordTerminalFreezeBreadcrumb('stale-visibility-latch', {
        reason,
        recoveryListenerCount: state.listeners.size
      })
    }
  } else if (fromWakeQuery && shown && (transitionedVisible || isDocumentHidden())) {
    reason = 'native-window-wake'
  }

  const shouldNotifyWake =
    fromWakeQuery && shown && nextVisible && (isDocumentHidden() || transitionedVisible)
  if (
    nextVisible !== prevVisible ||
    nextStale !== prevStale ||
    nextWakeShown !== prevWakeShown ||
    shouldNotifyWake
  ) {
    notifyRecoveryListeners(state, {
      stale: nextStale,
      visible: nextVisible,
      reason,
      ...(reason === 'native-window-wake'
        ? { resumeGeneration: wakeResumeGen ?? state.resumeGeneration }
        : {}),
      transitionedVisible
    })
  }
}

/** Queries main's authoritative window shown state using a single shared generation invalidated on visibility transitions. */
export function queryNativeWindowShown(fromWake = false, wakeResumeGen?: number): void {
  const state = getWindowVisibilityState()
  if (fromWake && (typeof document === 'undefined' || isDocumentHidden())) {
    state.wakeRecoveryEligible = true
  }
  const isWindowShown = typeof window !== 'undefined' ? window.api?.ui?.isWindowShown : undefined
  if (typeof isWindowShown !== 'function') {
    return
  }
  // Deduplicate identical in-flight queries, but let a wake query supersede any pre-wake ordinary query.
  if (
    state.inFlightQueryGen === state.queryGeneration &&
    (!fromWake || state.inFlightWakeRequested)
  ) {
    if (fromWake && wakeResumeGen !== undefined) {
      state.inFlightWakeResumeGen = wakeResumeGen
    }
    return
  }
  const gen = ++state.queryGeneration
  state.inFlightQueryGen = gen
  state.inFlightWakeRequested = fromWake
  state.inFlightWakeResumeGen = fromWake ? (wakeResumeGen ?? state.resumeGeneration) : null
  void isWindowShown()
    .then((shown) => {
      if (gen !== state.queryGeneration) {
        return
      }
      const wakeRequested = state.inFlightWakeRequested
      const resumeGen = state.inFlightWakeResumeGen
      state.inFlightQueryGen = null
      state.inFlightWakeRequested = false
      state.inFlightWakeResumeGen = null
      applyNativeShown(state, shown, wakeRequested, resumeGen)
    })
    .catch(() => {
      if (gen === state.queryGeneration) {
        state.inFlightQueryGen = null
        state.inFlightWakeRequested = false
        state.inFlightWakeResumeGen = null
      }
    })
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
    state.wakeRecoveryEligible = true
  }
  if (!state.listenersInstalled) {
    armIdleVisibilityClear(state, () => {
      invalidateInFlightQueries(state)
      state.wakeRecoveryEligible = false
      state.userProvenStale = false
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
  if (!state.userProvenStale && !state.wakeRecoveryEligible) {
    return false
  }
  const wasActive = isStaleOverrideActive(state)
  state.userProvenStale = false
  state.wakeRecoveryEligible = false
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
    invalidateInFlightQueries(state)
    const hadProof = state.wakeRecoveryEligible || state.userProvenStale
    const wasActive = isStaleOverrideActive(state)
    state.wakeRecoveryEligible = false
    state.userProvenStale = false
    recordTerminalFreezeBreadcrumb('visibilitychange', {
      state: typeof document !== 'undefined' ? document.visibilityState : 'visible',
      clearedStaleOverride: wasActive
    })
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
    applyNativeShown(state, shown, false, null)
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
    notifyRecoveryListeners(state, {
      stale: false,
      visible: true,
      reason: 'native-window-wake',
      resumeGeneration: resumeGen,
      transitionedVisible: false
    })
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
  if (state.wakeRecoveryEligible || state.userProvenStale) {
    armIdleVisibilityClear(state, () => {
      state.wakeRecoveryEligible = false
      state.userProvenStale = false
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
