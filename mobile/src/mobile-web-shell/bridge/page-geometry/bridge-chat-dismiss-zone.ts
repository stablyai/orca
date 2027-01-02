import * as z from 'zod'
import { BRIDGE_MAX_SAFE_AREA_INSET } from './bridge-safe-area-insets'

export const BRIDGE_CHAT_DISMISS_ZONE_NOTIFY = 'chatDismissZone'
export const LIVE_KEYBOARD_INSET_CSS_VAR = '--orca-live-kb-inset'
export const LIVE_KEYBOARD_TRANSITION_CSS_VAR = '--orca-live-kb-transition-duration'

const coord = z.number().finite().min(0).max(BRIDGE_MAX_SAFE_AREA_INSET)
/** The focused composer's height, and the part of the transcript a keyboard drag may start in. */
const BridgeChatDismissZoneSchema = z
  .object({ composerHeight: coord, startBottom: coord, startLeft: coord, startRight: coord })
  .refine((v) => v.composerHeight > 0 && v.startBottom > 0 && v.startRight > v.startLeft)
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
  (!!a &&
    !!b &&
    a.composerHeight === b.composerHeight &&
    a.startBottom === b.startBottom &&
    a.startLeft === b.startLeft &&
    a.startRight === b.startRight)

type Rect = {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
}

const half = (n: number) => Math.round(n * 2) / 2

/** `bar` is the composer, `inset` its padded box, `lower` the scrolling region that holds it, `chat` the chat's column. */
export function measureChatDismissZone(args: {
  readonly bar: Rect
  readonly inset: Rect | null
  readonly lower: Rect | null
  readonly chat: Rect | null
  readonly viewport: { readonly width: number; readonly height: number }
}): BridgeChatDismissZone | null {
  const { bar, inset, lower, chat, viewport } = args
  const floor = Math.min(viewport.height, lower?.bottom ?? viewport.height)
  const top = Math.max(0, bar.top, lower?.top ?? 0)
  const column = chat ?? inset ?? bar
  const zone = {
    composerHeight: half(Math.min(floor, Math.max(bar.bottom, inset?.bottom ?? 0)) - top),
    // Queued cards and prompts sit in the lower region above the composer and take their own drags.
    startBottom: half(Math.min(top, lower?.top ?? top)),
    startLeft: half(Math.max(0, column.left)),
    startRight: half(Math.min(viewport.width, column.right))
  }
  return Math.min(floor, bar.bottom) > top && BridgeChatDismissZoneSchema.safeParse(zone).success
    ? zone
    : null
}

export const isInteractiveKeyboardDragActive = (): boolean =>
  Reflect.get(globalThis, '__orcaInteractiveKeyboardDrag') === true

const dragSettledListeners = new Set<() => void>()
/** Columns riding the keyboard; each entry lands its column at once. */
const rides = new Set<() => void>()
export const isKeyboardMovingColumn = (): boolean =>
  isInteractiveKeyboardDragActive() || rides.size > 0
let committedInset: number | null = null
/** Where the last drag left the page, until the column it moved has taken it. */
let draggedInset: number | null = null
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
  draggedInset = committedInset
  dragSettledListeners.forEach((notify) => notify())
}
export function takeDraggedKeyboardInset(): number | null {
  const inset = draggedInset
  draggedInset = null
  return inset
}
/** Until the returned release, a column is on its way; a finger that takes the keyboard first calls `land`. */
export function startKeyboardRide(land: () => void): () => void {
  rides.add(land)
  return () => {
    if (rides.delete(land) && !isKeyboardMovingColumn()) {
      dragSettledListeners.forEach((notify) => notify())
    }
  }
}
function finishInteractiveKeyboardDrag(target: number | null, unchanged = false): void {
  if (target !== null && target < 0) {
    rides.forEach((land) => land())
    pendingSettle = null
    stopSettleDeadline()
    return stopSettleFrame()
  }
  if (target === null || insetMatches(committedInset, target, unchanged)) {
    // Unconditional: native wrote the live inset just before this call, even when the page already settled.
    return finalizeDrag()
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
  publish: (zone: BridgeChatDismissZone | null) => void
) {
  let held: BridgeChatDismissZone | null = null
  return {
    set: (zone: BridgeChatDismissZone | null) => {
      if (!sameChatDismissZone(held, zone)) {
        held = zone
        publish(zone)
      }
    },
    // On every init, clears included: a notify is one-way, and a lost clear would leave the shell on old bounds.
    reassert: () => publish(held),
    clear: () => void (held = null)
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
    committedInset = draggedInset = pendingSettle = null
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
