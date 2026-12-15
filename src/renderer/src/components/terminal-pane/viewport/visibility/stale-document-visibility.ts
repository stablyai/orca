// Tracks per-window native shown state and stale Chromium visibility overrides across macOS sleep/wake,
// native minimizes where Chromium stays 'visible', DOM-only panes, and 0-canvas WebGL rebuild gaps.

import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'

export type StaleVisibilityRecoveryReason =
  | 'user-input'
  | 'native-window-wake'
  | 'native-window-shown'
  | 'native-window-hidden'
  | 'document-visibilitychange'

export type StaleVisibilityRecoveryEvent = {
  stale: boolean
  visible: boolean
  reason: StaleVisibilityRecoveryReason
}

type StaleVisibilityRecoveryListener = (event?: StaleVisibilityRecoveryEvent) => void

type WindowVisibilityState = {
  listeners: Set<StaleVisibilityRecoveryListener>
  nativeWindowShown: boolean | null
  wakeRecoveryEligible: boolean
  visibilityProvenStale: boolean
  queryGeneration: number
  inFlightQueryGen: number | null
  inFlightWakeRequested: boolean
  listenersInstalled: boolean
  cleanupListeners: (() => void) | null
  idleVisibilityCleanup: (() => void) | null
}

const stateByWindow = new WeakMap<object, WindowVisibilityState>()
const fallbackWindowKey = {}

function getWindowState(): WindowVisibilityState {
  const key = typeof window !== 'undefined' && window ? window : fallbackWindowKey
  const existing = stateByWindow.get(key)
  if (existing) {
    return existing
  }
  const state: WindowVisibilityState = {
    listeners: new Set(),
    nativeWindowShown: null,
    wakeRecoveryEligible: false,
    visibilityProvenStale: false,
    queryGeneration: 0,
    inFlightQueryGen: null,
    inFlightWakeRequested: false,
    listenersInstalled: false,
    cleanupListeners: null,
    idleVisibilityCleanup: null
  }
  stateByWindow.set(key, state)
  return state
}

const isDocumentHidden = (): boolean =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden'

const isWindowEffectivelyVisible = (state: WindowVisibilityState): boolean =>
  state.nativeWindowShown !== false &&
  (typeof document === 'undefined' ||
    document.visibilityState === 'visible' ||
    state.visibilityProvenStale)

function notifyRecoveryListeners(
  state: WindowVisibilityState,
  event: StaleVisibilityRecoveryEvent
): void {
  for (const listener of Array.from(state.listeners)) {
    try {
      listener(event)
    } catch {
      // Why: one pane's recovery failure must not starve the other panes'.
    }
  }
}

function clearIdleVisibilityCleanup(state: WindowVisibilityState): void {
  state.idleVisibilityCleanup?.()
  state.idleVisibilityCleanup = null
}

function armIdleVisibilityClear(state: WindowVisibilityState, onFire: () => void): void {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return
  }
  clearIdleVisibilityCleanup(state)
  const handle = (): void => {
    state.idleVisibilityCleanup = null
    onFire()
  }
  document.addEventListener('visibilitychange', handle, { once: true })
  state.idleVisibilityCleanup = () => {
    document.removeEventListener('visibilitychange', handle)
    state.idleVisibilityCleanup = null
  }
}

function invalidateInFlightQueries(state: WindowVisibilityState): void {
  state.queryGeneration += 1
  state.inFlightQueryGen = null
  state.inFlightWakeRequested = false
}

export const isWindowNativelyHidden = (): boolean => getWindowState().nativeWindowShown === false

export const isNativeWakeWindowShown = (): boolean => {
  const state = getWindowState()
  return state.wakeRecoveryEligible && state.nativeWindowShown === true
}

export const isDocumentVisibilityProvenStale = (): boolean => {
  const state = getWindowState()
  return state.nativeWindowShown !== false && state.visibilityProvenStale
}

function applyNativeShown(
  state: WindowVisibilityState,
  shown: boolean,
  fromWakeQuery: boolean
): void {
  const prevVisible = isWindowEffectivelyVisible(state)
  const prevWakeShown = state.wakeRecoveryEligible && state.nativeWindowShown === true
  state.nativeWindowShown = shown
  let reason: StaleVisibilityRecoveryReason = shown ? 'native-window-shown' : 'native-window-hidden'
  if (!shown) {
    state.visibilityProvenStale = false
  } else if (state.wakeRecoveryEligible && isDocumentHidden()) {
    state.visibilityProvenStale = true
    reason = 'native-window-wake'
    recordTerminalFreezeBreadcrumb('stale-visibility-latch', {
      reason,
      recoveryListenerCount: state.listeners.size
    })
  } else if (state.wakeRecoveryEligible && typeof document === 'undefined') {
    reason = 'native-window-wake'
  }
  const nextVisible = isWindowEffectivelyVisible(state)
  const nextWakeShown = state.wakeRecoveryEligible && state.nativeWindowShown === true
  if (
    nextVisible !== prevVisible ||
    nextWakeShown !== prevWakeShown ||
    (fromWakeQuery && shown && nextVisible)
  ) {
    notifyRecoveryListeners(state, {
      stale: state.visibilityProvenStale,
      visible: nextVisible,
      reason: fromWakeQuery && shown ? 'native-window-wake' : reason
    })
  }
}

/** Queries main's authoritative window shown state using a single shared generation invalidated on visibility transitions. */
export function queryNativeWindowShown(fromWake = false): void {
  const state = getWindowState()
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
    return
  }
  const gen = ++state.queryGeneration
  state.inFlightQueryGen = gen
  state.inFlightWakeRequested = fromWake
  void isWindowShown()
    .then((shown) => {
      if (gen !== state.queryGeneration) {
        return
      }
      const wakeRequested = state.inFlightWakeRequested
      state.inFlightQueryGen = null
      state.inFlightWakeRequested = false
      applyNativeShown(state, shown, wakeRequested)
    })
    .catch(() => {
      if (gen === state.queryGeneration) {
        state.inFlightQueryGen = null
        state.inFlightWakeRequested = false
      }
    })
}

/** Shares native wake or input proof that Chromium's hidden state is stale, notifying PTY delivery, snapshot restore, and wake recovery subscribers. */
export function markDocumentVisibilityProvenStale(
  reason: 'user-input' | 'native-window-wake' = 'native-window-wake'
): boolean {
  const state = getWindowState()
  if (state.visibilityProvenStale || !isDocumentHidden() || state.nativeWindowShown === false) {
    return false
  }
  state.visibilityProvenStale = true
  if (!state.listenersInstalled) {
    armIdleVisibilityClear(state, () => {
      invalidateInFlightQueries(state)
      state.wakeRecoveryEligible = false
      state.visibilityProvenStale = false
    })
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
  notifyRecoveryListeners(state, { stale: true, visible: true, reason })
  return true
}

/** Clears stale-visibility override when main reports an authoritative native hide/minimize so hidden PTY gating resumes immediately. */
export function clearDocumentVisibilityProvenStale(): boolean {
  const state = getWindowState()
  if (!state.visibilityProvenStale) {
    return false
  }
  state.visibilityProvenStale = false
  clearIdleVisibilityCleanup(state)
  notifyRecoveryListeners(state, {
    stale: false,
    visible: isWindowEffectivelyVisible(state),
    reason: 'native-window-hidden'
  })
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
    const hadWakeOrStale = state.wakeRecoveryEligible || state.visibilityProvenStale
    state.wakeRecoveryEligible = false
    const wasStale = state.visibilityProvenStale
    state.visibilityProvenStale = false
    recordTerminalFreezeBreadcrumb('visibilitychange', {
      state: typeof document !== 'undefined' ? document.visibilityState : 'visible',
      clearedStaleOverride: wasStale
    })
    if (hadWakeOrStale) {
      notifyRecoveryListeners(state, {
        stale: false,
        visible: isWindowEffectivelyVisible(state),
        reason: 'document-visibilitychange'
      })
    }
  }
  const onNativeShownChanged = (shown: boolean): void => {
    invalidateInFlightQueries(state)
    applyNativeShown(state, shown, false)
  }
  const onSystemResumed = (): void => queryNativeWindowShown(true)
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
  state.visibilityProvenStale = false
  state.cleanupListeners?.()
  state.cleanupListeners = null
  clearIdleVisibilityCleanup(state)
  if (state.wakeRecoveryEligible) {
    armIdleVisibilityClear(state, () => {
      state.wakeRecoveryEligible = false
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
  const state = getWindowState()
  installGlobalListeners(state)
  state.listeners.add(listener)
  return () => {
    state.listeners.delete(listener)
    if (state.listeners.size === 0) {
      removeGlobalListeners(state)
    }
  }
}
