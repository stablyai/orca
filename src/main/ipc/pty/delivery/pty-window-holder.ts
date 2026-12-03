import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { getPtyHostBindings } from '../pty-host-bindings'
import type { PtyRendererDelivery, RendererPtyDeliveryAccounting } from '../session'
import type { RendererNavigationDetails } from '../provider/listener-lifecycle'

export type PtyWindowDeliverySlot = {
  readonly webContentsId: number
  readonly window: PtyRendererDelivery
  deliveryAccountingByPty: Map<string, RendererPtyDeliveryAccounting>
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

function isWebContentsLive(contents: Pick<WebContents, 'isDestroyed'> | null | undefined): boolean {
  return Boolean(
    contents && !(typeof contents.isDestroyed === 'function' && contents.isDestroyed())
  )
}

function createSlot(window: PtyRendererDelivery): PtyWindowDeliverySlot {
  return {
    webContentsId: window.webContents.id,
    window,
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

/**
 * Maps each PTY to its single holding window and owns per-window delivery state.
 * PTYs without an explicit holder default to the main window until ownership moves them.
 */
export class PtyWindowHolderRegistry {
  private defaultSlot: PtyWindowDeliverySlot | null = null
  private readonly slotsByWebContentsId = new Map<number, PtyWindowDeliverySlot>()
  private readonly holderByPtyId = new Map<string, PtyWindowDeliverySlot>()
  private lifecycleCallbacks: PtyWindowLifecycleCallbacks | null = null

  constructor(defaultWindow?: PtyRendererDelivery) {
    if (defaultWindow) {
      this.defaultSlot = this.registerWindow(defaultWindow)
    }
  }

  setLifecycleCallbacks(callbacks: PtyWindowLifecycleCallbacks | null): void {
    this.lifecycleCallbacks = callbacks
    for (const slot of this.slotsByWebContentsId.values()) {
      this.attachSlotLifecycleListeners(slot)
    }
  }

  getDefaultSlot(): PtyWindowDeliverySlot | null {
    return this.defaultSlot
  }

  getDefaultWindow(): PtyRendererDelivery | null {
    return this.defaultSlot && isPtyRendererWindowLive(this.defaultSlot.window)
      ? this.defaultSlot.window
      : null
  }

  setDefaultWindow(window: PtyRendererDelivery | null | undefined): PtyWindowDeliverySlot | null {
    if (!window) {
      this.defaultSlot = null
      return null
    }
    const slot = this.registerWindow(window)
    this.defaultSlot = slot
    // PTYs explicitly pointing at the new default collapse to the fallback entry.
    for (const [ptyId, holder] of this.holderByPtyId) {
      if (holder === slot) {
        this.holderByPtyId.delete(ptyId)
      }
    }
    return slot
  }

  registerWindow(window: PtyRendererDelivery): PtyWindowDeliverySlot {
    const id = window.webContents.id
    const existing = this.slotsByWebContentsId.get(id)
    if (existing && existing.window === window) {
      return existing
    }
    if (existing) {
      this.teardownSlot(existing)
    }
    const slot = createSlot(window)
    this.slotsByWebContentsId.set(id, slot)
    this.attachSlotLifecycleListeners(slot)
    return slot
  }

  /** Hot path: single map lookup, zero allocations. */
  resolveSlot(ptyId: string): PtyWindowDeliverySlot | null {
    return this.holderByPtyId.get(ptyId) ?? this.defaultSlot
  }

  /** Hot path: single map lookup plus liveness check, zero allocations. */
  resolveLiveSlot(ptyId: string): PtyWindowDeliverySlot | null {
    const slot = this.holderByPtyId.get(ptyId) ?? this.defaultSlot
    return slot && isPtyRendererWindowLive(slot.window) ? slot : null
  }

  resolveLiveWindow(ptyId: string): PtyRendererDelivery | null {
    const slot = this.holderByPtyId.get(ptyId) ?? this.defaultSlot
    return slot && isPtyRendererWindowLive(slot.window) ? slot.window : null
  }

  isHoldingWindowEvent(event: IpcMainEvent | IpcMainInvokeEvent, ptyId: string): boolean {
    const slot = this.resolveLiveSlot(ptyId)
    return slot !== null && event.sender === slot.window.webContents
  }

  /** Resolves a registered delivery slot or lazily registers a live full-trust window. */
  resolveSlotForSender(sender: WebContents): PtyWindowDeliverySlot | null {
    if (!isWebContentsLive(sender)) {
      return null
    }
    const existing = this.slotsByWebContentsId.get(sender.id)
    if (existing) {
      return existing.window.webContents === sender && isPtyRendererWindowLive(existing.window)
        ? existing
        : null
    }
    const resolved = getPtyHostBindings().resolveFullTrustWindowOfSender?.(sender) ?? null
    if (!resolved || resolved.webContents !== sender || !isPtyRendererWindowLive(resolved)) {
      return null
    }
    return this.registerWindow(resolved)
  }

  hasAnyLiveWindow(): boolean {
    for (const slot of this.slotsByWebContentsId.values()) {
      if (isPtyRendererWindowLive(slot.window)) {
        return true
      }
    }
    return false
  }

  hasAnyReadyWindow(): boolean {
    for (const slot of this.slotsByWebContentsId.values()) {
      if (slot.dispatcherReady && isPtyRendererWindowLive(slot.window)) {
        return true
      }
    }
    return false
  }

  isDefaultOrAnyWindowReady(): boolean {
    if (this.defaultSlot && isPtyRendererWindowLive(this.defaultSlot.window)) {
      return this.defaultSlot.dispatcherReady
    }
    return this.hasAnyReadyWindow()
  }

  forEachSlot(fn: (slot: PtyWindowDeliverySlot) => void): void {
    for (const slot of this.slotsByWebContentsId.values()) {
      fn(slot)
    }
  }

  /** Returns all explicitly held PTY IDs for a slot. */
  getExplicitPtyIdsForSlot(slot: PtyWindowDeliverySlot): string[] {
    const ids: string[] = []
    for (const [ptyId, holder] of this.holderByPtyId) {
      if (holder === slot) {
        ids.push(ptyId)
      }
    }
    return ids
  }

  clearHolder(ptyId: string): void {
    this.holderByPtyId.delete(ptyId)
  }

  /**
   * Attach-before-detach move: validates and attaches the target window first, atomically
   * switches the PTY's sole holder, and only then detaches the previous holder.
   */
  movePty(
    ptyId: string,
    targetWindow: PtyRendererDelivery | null,
    onDetachedFromPrevious: (
      ptyId: string,
      previousSlot: PtyWindowDeliverySlot | null,
      nextSlot: PtyWindowDeliverySlot
    ) => void
  ): boolean {
    if (!ptyId) {
      return false
    }
    const nextWindow = targetWindow ?? this.defaultSlot?.window ?? null
    if (!isPtyRendererWindowLive(nextWindow)) {
      return false
    }
    // 1. Attach target slot first so we never detach if the target is unusable.
    const nextSlot = this.registerWindow(nextWindow)
    const previousSlot = this.resolveSlot(ptyId)
    if (previousSlot === nextSlot) {
      return true
    }
    // 2. Atomically switch the sole holder before detaching the previous window.
    if (nextSlot === this.defaultSlot) {
      this.holderByPtyId.delete(ptyId)
    } else {
      this.holderByPtyId.set(ptyId, nextSlot)
    }
    // 3. Detach previous holder state after the new holder is live and bound.
    onDetachedFromPrevious(ptyId, previousSlot, nextSlot)
    return true
  }

  removeSlot(slot: PtyWindowDeliverySlot): void {
    this.teardownSlot(slot)
    if (this.slotsByWebContentsId.get(slot.webContentsId) === slot) {
      this.slotsByWebContentsId.delete(slot.webContentsId)
    }
    if (this.defaultSlot === slot) {
      this.defaultSlot = null
    }
    for (const [ptyId, holder] of this.holderByPtyId) {
      if (holder === slot) {
        this.holderByPtyId.delete(ptyId)
      }
    }
  }

  dispose(): void {
    for (const slot of this.slotsByWebContentsId.values()) {
      this.teardownSlot(slot)
    }
    this.slotsByWebContentsId.clear()
    this.holderByPtyId.clear()
    this.defaultSlot = null
    this.lifecycleCallbacks = null
  }

  private teardownSlot(slot: PtyWindowDeliverySlot): void {
    clearSlotTimers(slot)
    slot.lifecycleTeardown?.()
    slot.lifecycleTeardown = null
  }

  private attachSlotLifecycleListeners(slot: PtyWindowDeliverySlot): void {
    slot.lifecycleTeardown?.()
    slot.lifecycleTeardown = null
    const callbacks = this.lifecycleCallbacks
    if (!callbacks) {
      return
    }
    const contents = slot.window.webContents
    const onNavigation = (details: RendererNavigationDetails): void => {
      if (!details.isMainFrame || details.isSameDocument) {
        return
      }
      callbacks.onLifecycleReset(slot)
    }
    const onFinishLoad = (): void => {
      callbacks.onGateReset(slot)
    }
    const onGone = (): void => {
      callbacks.onLifecycleReset(slot)
      callbacks.onGateReset(slot)
    }
    const onDestroyed = (): void => {
      callbacks.onDestroyed(slot)
    }
    contents.on('did-start-navigation', onNavigation)
    contents.on('did-finish-load', onFinishLoad)
    contents.on('render-process-gone', onGone)
    contents.on('destroyed', onDestroyed)
    slot.lifecycleTeardown = () => {
      contents.removeListener('did-start-navigation', onNavigation)
      contents.removeListener('did-finish-load', onFinishLoad)
      contents.removeListener('render-process-gone', onGone)
      contents.removeListener('destroyed', onDestroyed)
    }
  }
}

export {
  clearPtyWindowHolder,
  disposeActivePtyWindowHolders,
  movePtyToWindow,
  resolvePtyHolderWindow,
  setActivePtyWindowHolderBridges,
  setDefaultPtyHolderWindow,
  setPtyWindowHolder
} from './pty-window-holder-bridge'
