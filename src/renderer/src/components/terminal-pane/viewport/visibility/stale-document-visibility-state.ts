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
  resumeGeneration?: number
  transitionedVisible?: boolean
}

export type StaleVisibilityRecoveryListener = (event?: StaleVisibilityRecoveryEvent) => void

export type WindowVisibilityState = {
  listeners: Set<StaleVisibilityRecoveryListener>
  nativeWindowShown: boolean | null
  wakeRecoveryEligible: boolean
  userProvenStale: boolean
  resumeGeneration: number
  queryGeneration: number
  inFlightQueryGen: number | null
  inFlightWakeRequested: boolean
  inFlightWakeResumeGen: number | null
  listenersInstalled: boolean
  cleanupListeners: (() => void) | null
  idleVisibilityCleanup: (() => void) | null
}

const stateByWindow = new WeakMap<object, WindowVisibilityState>()
const fallbackWindowKey = {}

export function getWindowVisibilityState(): WindowVisibilityState {
  const key = typeof window !== 'undefined' && window ? window : fallbackWindowKey
  const existing = stateByWindow.get(key)
  if (existing) {
    return existing
  }
  const state: WindowVisibilityState = {
    listeners: new Set(),
    nativeWindowShown: null,
    wakeRecoveryEligible: false,
    userProvenStale: false,
    resumeGeneration: 0,
    queryGeneration: 0,
    inFlightQueryGen: null,
    inFlightWakeRequested: false,
    inFlightWakeResumeGen: null,
    listenersInstalled: false,
    cleanupListeners: null,
    idleVisibilityCleanup: null
  }
  stateByWindow.set(key, state)
  return state
}

export const isDocumentHidden = (): boolean =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden'

export const isStaleOverrideActive = (state: WindowVisibilityState): boolean =>
  state.nativeWindowShown !== false &&
  isDocumentHidden() &&
  (state.userProvenStale || (state.wakeRecoveryEligible && state.nativeWindowShown === true))

export const isWindowEffectivelyVisible = (state: WindowVisibilityState): boolean =>
  state.nativeWindowShown !== false &&
  (typeof document === 'undefined' ||
    document.visibilityState === 'visible' ||
    isStaleOverrideActive(state))

export function notifyRecoveryListeners(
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

export function clearIdleVisibilityCleanup(state: WindowVisibilityState): void {
  state.idleVisibilityCleanup?.()
  state.idleVisibilityCleanup = null
}

export function armIdleVisibilityClear(state: WindowVisibilityState, onFire: () => void): void {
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

export function invalidateInFlightQueries(state: WindowVisibilityState): void {
  state.queryGeneration += 1
  state.inFlightQueryGen = null
  state.inFlightWakeRequested = false
  state.inFlightWakeResumeGen = null
}
