// After macOS display sleep, Chromium can stay hidden without visibilitychange; real input overrides that stale state until the tracker changes again, preventing visible PTYs from losing delivery.

import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'

export type StaleVisibilityRecoveryReason = 'user-input' | 'native-window-wake'
export type StaleVisibilityRecoveryEvent = {
  stale: boolean
  reason: StaleVisibilityRecoveryReason | 'native-window-hidden'
}
type StaleVisibilityRecoveryListener = (event?: StaleVisibilityRecoveryEvent) => void

const recoveryListeners = new Set<StaleVisibilityRecoveryListener>()
let visibilityProvenStale = false
let globalListenersInstalled = false
let idleVisibilityCleanup: (() => void) | null = null

export function isDocumentVisibilityProvenStale(): boolean {
  return visibilityProvenStale
}

function notifyRecoveryListeners(event: StaleVisibilityRecoveryEvent): void {
  for (const listener of recoveryListeners) {
    try {
      listener(event)
    } catch {
      // Why: one pane's recovery failure must not starve the other panes'.
    }
  }
}

function clearIdleVisibilityCleanup(): void {
  idleVisibilityCleanup?.()
  idleVisibilityCleanup = null
}

/** Shares native wake or input proof that Chromium's hidden state is stale, notifying PTY delivery, snapshot restore, and wake recovery subscribers. */
export function markDocumentVisibilityProvenStale(
  reason: StaleVisibilityRecoveryReason = 'native-window-wake'
): boolean {
  if (
    visibilityProvenStale ||
    typeof document === 'undefined' ||
    document.visibilityState !== 'hidden'
  ) {
    return false
  }
  visibilityProvenStale = true
  if (!globalListenersInstalled && typeof document.addEventListener === 'function') {
    clearIdleVisibilityCleanup()
    document.addEventListener('visibilitychange', onDocumentVisibilityChange, { once: true })
    idleVisibilityCleanup = () => {
      document.removeEventListener('visibilitychange', onDocumentVisibilityChange)
    }
  }
  recordTerminalFreezeBreadcrumb('stale-visibility-latch', {
    reason,
    recoveryListenerCount: recoveryListeners.size
  })
  if (reason === 'user-input') {
    console.warn(
      '[terminal] user input arrived while document.visibilityState is hidden — treating occlusion state as stale and re-syncing terminal delivery',
      { recoveryListenerCount: recoveryListeners.size }
    )
  }
  notifyRecoveryListeners({ stale: true, reason })
  return true
}

/** Clears stale-visibility override when main reports an authoritative native hide/minimize so hidden PTY gating resumes immediately. */
export function clearDocumentVisibilityProvenStale(): boolean {
  if (!visibilityProvenStale) {
    return false
  }
  visibilityProvenStale = false
  clearIdleVisibilityCleanup()
  notifyRecoveryListeners({ stale: false, reason: 'native-window-hidden' })
  return true
}

function onUserInteractionWithDocument(): void {
  markDocumentVisibilityProvenStale('user-input')
}

function onDocumentVisibilityChange(): void {
  clearIdleVisibilityCleanup()
  recordTerminalFreezeBreadcrumb('visibilitychange', {
    state: document.visibilityState,
    clearedStaleOverride: visibilityProvenStale
  })
  // A genuine visibilitychange restores tracker authority.
  visibilityProvenStale = false
}

function installGlobalListeners(): void {
  if (
    globalListenersInstalled ||
    typeof document === 'undefined' ||
    typeof window === 'undefined' ||
    typeof document.addEventListener !== 'function'
  ) {
    return
  }
  clearIdleVisibilityCleanup()
  globalListenersInstalled = true
  // Capture input before app stopPropagation can hide the visibility evidence.
  document.addEventListener('keydown', onUserInteractionWithDocument, {
    capture: true,
    passive: true
  })
  document.addEventListener('pointerdown', onUserInteractionWithDocument, {
    capture: true,
    passive: true
  })
  window.addEventListener('focus', onUserInteractionWithDocument)
  document.addEventListener('visibilitychange', onDocumentVisibilityChange)
}

function removeGlobalListeners(): void {
  if (!globalListenersInstalled) {
    return
  }
  globalListenersInstalled = false
  visibilityProvenStale = false
  clearIdleVisibilityCleanup()
  document.removeEventListener('keydown', onUserInteractionWithDocument, { capture: true })
  document.removeEventListener('pointerdown', onUserInteractionWithDocument, { capture: true })
  window.removeEventListener('focus', onUserInteractionWithDocument)
  document.removeEventListener('visibilitychange', onDocumentVisibilityChange)
}

// Reuse each pane’s visibilitychange recovery for gate resync and hidden-output restore.
export function registerStaleDocumentVisibilityRecovery(
  listener: StaleVisibilityRecoveryListener
): () => void {
  installGlobalListeners()
  recoveryListeners.add(listener)
  return () => {
    recoveryListeners.delete(listener)
    if (recoveryListeners.size === 0) {
      removeGlobalListeners()
    }
  }
}
