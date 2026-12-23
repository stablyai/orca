import * as z from 'zod'
import { BRIDGE_CHAT_DISMISS_ZONE_GRANT } from '../protocol/bridge-frame-fields'
import { BRIDGE_MAX_SAFE_AREA_INSET } from './bridge-safe-area-insets'

export const BRIDGE_CHAT_DISMISS_ZONE_NOTIFY = 'chatDismissZone'
export const LIVE_KEYBOARD_INSET_CSS_VAR = '--orca-live-kb-inset'
export const LIVE_KEYBOARD_TRANSITION_CSS_VAR = '--orca-live-kb-transition-duration'

const cap = BRIDGE_MAX_SAFE_AREA_INSET
const coord = z.number().finite().min(0).max(cap)
export const BridgeChatDismissZoneSchema = z
  .object({ composerTop: coord, composerHeight: coord })
  .refine((v) => v.composerTop > 0 && v.composerHeight > 0)
export type BridgeChatDismissZone = z.infer<typeof BridgeChatDismissZoneSchema>

export const BRIDGE_CHAT_DISMISS_ZONE_NOTIFY_FIELDS = {
  type: z.literal('notify'),
  name: z.literal(BRIDGE_CHAT_DISMISS_ZONE_NOTIFY),
  zone: BridgeChatDismissZoneSchema.nullable()
} as const

export const sameChatDismissZone = (
  a: BridgeChatDismissZone | null,
  b: BridgeChatDismissZone | null
): boolean =>
  a === b ||
  (!!a && !!b && a.composerTop === b.composerTop && a.composerHeight === b.composerHeight)

const half = (n: number) => Math.round(n * 2) / 2
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function normalizeChatDismissZone(
  raw: { readonly composerTop: number; readonly composerHeight: number } | null | undefined,
  viewportHeight?: number
): BridgeChatDismissZone | null {
  if (!raw || !Number.isFinite(raw.composerTop) || !Number.isFinite(raw.composerHeight)) {
    return null
  }
  const maxY =
    viewportHeight && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? Math.min(viewportHeight, cap)
      : cap
  const top = clamp(raw.composerTop, 0, maxY)
  const composerTop = half(top)
  const composerHeight = Math.min(half(clamp(raw.composerHeight, 0, maxY - top)), cap)
  return composerTop > 0 && composerHeight > 0 && composerTop <= cap
    ? { composerTop, composerHeight }
    : null
}

type Rect = {
  readonly top: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

export function measureChatDismissZone({
  barRect,
  insetRect,
  clipRect,
  viewportHeight
}: {
  readonly barRect: Rect | null
  readonly insetRect?: Rect | null
  readonly clipRect?: Rect | null
  readonly viewportHeight: number
}): BridgeChatDismissZone | null {
  if (!barRect || barRect.width <= 0 || barRect.height <= 0 || viewportHeight <= 0) {
    return null
  }
  const clipBottom = clipRect ? Math.min(viewportHeight, clipRect.bottom) : viewportHeight
  const top = Math.max(clipRect ? Math.max(0, clipRect.top) : 0, barRect.top)
  if (Math.min(clipBottom, barRect.bottom) <= top) {
    return null
  }
  const bottom =
    insetRect && insetRect.height > 0 ? Math.max(barRect.bottom, insetRect.bottom) : barRect.bottom
  return normalizeChatDismissZone(
    { composerTop: top, composerHeight: Math.max(0, Math.min(clipBottom, bottom) - top) },
    viewportHeight
  )
}

export const isInteractiveKeyboardDragActive = (): boolean =>
  Reflect.get(globalThis, '__orcaInteractiveKeyboardDrag') === true

const dragSettledListeners = new Set<() => void>()
let committedInset: number | null = null
let pendingSettle: readonly [number, boolean] | null = null
let settleFrame: number | null = null
let settleDeadline: ReturnType<typeof setTimeout> | null = null
// The shell's matching inset follows a drag within a frame or two; without it, layout must not stay frozen.
const SETTLE_DEADLINE_MS = 500

const stopSettleFrame = (): void => {
  if (settleFrame !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(settleFrame)
  }
  settleFrame = null
}
const stopSettleDeadline = (): void => {
  if (settleDeadline !== null) {
    clearTimeout(settleDeadline)
  }
  settleDeadline = null
}
const insetMatches = (s: number | null, target: number, unchanged: boolean): boolean =>
  s === null || (target === 0 ? s === 0 : s > 0 && (unchanged || Math.abs(s - target) <= 1))
const finalizeDrag = (): void => {
  pendingSettle = null
  stopSettleFrame()
  stopSettleDeadline()
  const style = typeof document !== 'undefined' ? document.documentElement.style : null
  style?.removeProperty(LIVE_KEYBOARD_TRANSITION_CSS_VAR)
  style?.removeProperty(LIVE_KEYBOARD_INSET_CSS_VAR)
  Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', false)
  dragSettledListeners.forEach((notify) => notify())
}
export function finishInteractiveKeyboardDrag(target: number | null, unchanged = false): void {
  if (target !== null && target < 0) {
    pendingSettle = null
    stopSettleDeadline()
    return stopSettleFrame()
  }
  if (target === null || insetMatches(committedInset, target, unchanged)) {
    if (pendingSettle !== null || isInteractiveKeyboardDragActive()) {
      finalizeDrag()
    }
    return
  }
  pendingSettle = [target, unchanged]
  stopSettleDeadline()
  settleDeadline = setTimeout(finalizeDrag, SETTLE_DEADLINE_MS)
}
export function syncSettledKeyboardInset(inset: number, defer = false): void {
  stopSettleFrame()
  const apply = () => {
    committedInset = Math.max(0, inset)
    if (pendingSettle && insetMatches(committedInset, pendingSettle[0], pendingSettle[1])) {
      finalizeDrag()
    }
  }
  settleFrame =
    defer && typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => ((settleFrame = null), apply()))
      : (apply(), null)
}

export function subscribeInteractiveKeyboardDragSettled(listener: () => void): () => void {
  dragSettledListeners.add(listener)
  if (dragSettledListeners.size === 1) {
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDragSettled', () =>
      dragSettledListeners.forEach((notify) => notify())
    )
  }
  return () => {
    dragSettledListeners.delete(listener)
    if (dragSettledListeners.size === 0) {
      Reflect.deleteProperty(globalThis, '__orcaInteractiveKeyboardDragSettled')
    }
  }
}

export function freezeDuringInteractiveKeyboardDrag(run: () => void, onlyIfDeferred = false) {
  let deferred = false
  const dispose = subscribeInteractiveKeyboardDragSettled(() => {
    if ((!onlyIfDeferred || deferred) && !isInteractiveKeyboardDragActive()) {
      deferred = false
      run()
    }
  })
  return {
    run: () => (isInteractiveKeyboardDragActive() ? void (deferred = true) : run()),
    active: isInteractiveKeyboardDragActive,
    dispose
  }
}

export function createPageChatDismissZoneClaims(
  publish: (zone: BridgeChatDismissZone | null) => void,
  hasGrant: (name: string) => boolean
) {
  let held: BridgeChatDismissZone | null = null
  let pendingReady = false
  let lastSessionId: string | null = null
  let lastGranted = false
  return {
    set: (zone: BridgeChatDismissZone | null) => {
      if (!sameChatDismissZone(held, zone)) {
        held = zone
        publish(zone)
      }
    },
    noteReady: () => void (pendingReady = true),
    acceptInit: (sessionId: string) => {
      const granted = hasGrant(BRIDGE_CHAT_DISMISS_ZONE_GRANT)
      const reassert = pendingReady || lastSessionId !== sessionId || (!lastGranted && granted)
      pendingReady = false
      lastSessionId = sessionId
      lastGranted = granted
      if (reassert && held !== null) {
        publish(held)
      }
    },
    clear: () => {
      held = lastSessionId = null
      pendingReady = lastGranted = false
    }
  }
}

type Publisher = (zone: BridgeChatDismissZone | null) => void
let activePublisher: Publisher | null = null
let activeOwner: symbol | null = null
let activeZone: BridgeChatDismissZone | null = null

export const hasChatDismissZonePublisher = (): boolean => activePublisher !== null

export function publishChatDismissZonePublisher(publisher: Publisher | null): void {
  activePublisher = publisher
  if (publisher === null) {
    committedInset = pendingSettle = null
    stopSettleFrame()
    stopSettleDeadline()
    Reflect.deleteProperty(globalThis, '__orcaInteractiveKeyboardDragEnd')
    return
  }
  Reflect.set(globalThis, '__orcaInteractiveKeyboardDragEnd', finishInteractiveKeyboardDrag)
  if (activeZone !== null) {
    publisher(activeZone)
  }
}

export function reportChatDismissZone(owner: symbol, zone: BridgeChatDismissZone | null): void {
  if (zone === null && activeOwner !== owner) {
    return
  }
  activeOwner = zone === null ? null : owner
  if (!sameChatDismissZone(activeZone, zone)) {
    activeZone = zone
    activePublisher?.(zone)
  }
}
