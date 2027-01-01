import type {
  PtyRendererDelivery,
  PtyWebContents
} from '../../../runtime/terminal/pty/pty-host-bindings'
import type { RendererPtyDeliveryAccounting } from '../session'

export type PtyWindowDeliverySlot = {
  readonly webContentsId: number
  readonly window: PtyRendererDelivery
  readonly webContents: PtyWebContents
  deliveryAccountingByPty: Map<string, RendererPtyDeliveryAccounting>
  recordedInputByPty?: Map<string, { stream: string; seq: number }>
  inFlightTotalChars: number
  dispatcherReady: boolean
  dispatcherReadyWatchdogTimer: ReturnType<typeof setTimeout> | null
  deliveryResyncOutstandingRequestId: number | null
  deliveryResyncTimer: ReturnType<typeof setTimeout> | null
  deliveryResyncUnansweredWarnLogged: boolean
  lastAckReceivedAtMs: number | null
  pendingHiddenOutputActivity: Set<string> | null
  pendingHiddenOutputActivityTimer: ReturnType<typeof setTimeout> | null
  lifecycleTeardown: (() => void) | null
}

export type PtyWindowLifecycleCallbacks = {
  onLifecycleReset: (slot: PtyWindowDeliverySlot) => void
  onGateReset: (slot: PtyWindowDeliverySlot) => void
  onDestroyed: (slot: PtyWindowDeliverySlot) => void
}

export function isPtyRendererWindowLive(
  window: PtyRendererDelivery | null | undefined
): window is PtyRendererDelivery {
  if (!window || window.isDestroyed()) {
    return false
  }
  const contents = window.webContents
  return Boolean(
    contents && !(typeof contents.isDestroyed === 'function' && contents.isDestroyed())
  )
}

export function isPtyWindowSlotLive(
  slot: PtyWindowDeliverySlot | null | undefined
): slot is PtyWindowDeliverySlot {
  if (!slot || slot.window.isDestroyed()) {
    return false
  }
  const contents = slot.webContents
  return Boolean(
    contents && !(typeof contents.isDestroyed === 'function' && contents.isDestroyed())
  )
}

export function isWebContentsLive(
  contents: Pick<PtyWebContents, 'isDestroyed'> | null | undefined
): boolean {
  return Boolean(
    contents && !(typeof contents.isDestroyed === 'function' && contents.isDestroyed())
  )
}

export function createPtyWindowSlot(window: PtyRendererDelivery): PtyWindowDeliverySlot {
  const webContents = window.webContents
  return {
    webContentsId: webContents.id,
    window,
    webContents,
    deliveryAccountingByPty: new Map(),
    inFlightTotalChars: 0,
    dispatcherReady: false,
    dispatcherReadyWatchdogTimer: null,
    deliveryResyncOutstandingRequestId: null,
    deliveryResyncTimer: null,
    deliveryResyncUnansweredWarnLogged: false,
    lastAckReceivedAtMs: null,
    pendingHiddenOutputActivity: null,
    pendingHiddenOutputActivityTimer: null,
    lifecycleTeardown: null
  }
}

export function clearSlotTimers(slot: PtyWindowDeliverySlot): void {
  if (slot.dispatcherReadyWatchdogTimer) {
    clearTimeout(slot.dispatcherReadyWatchdogTimer)
    slot.dispatcherReadyWatchdogTimer = null
  }
  if (slot.deliveryResyncTimer) {
    clearTimeout(slot.deliveryResyncTimer)
    slot.deliveryResyncTimer = null
  }
  slot.deliveryResyncOutstandingRequestId = null
  if (slot.pendingHiddenOutputActivityTimer) {
    clearTimeout(slot.pendingHiddenOutputActivityTimer)
    slot.pendingHiddenOutputActivityTimer = null
  }
  slot.pendingHiddenOutputActivity = null
}
