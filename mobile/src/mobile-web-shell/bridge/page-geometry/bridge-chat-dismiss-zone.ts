import * as z from 'zod'
import { BRIDGE_MAX_SAFE_AREA_INSET } from './bridge-safe-area-insets'

export const BRIDGE_CHAT_DISMISS_ZONE_NOTIFY = 'chatDismissZone'
export const LIVE_KEYBOARD_INSET_CSS_VAR = '--orca-live-kb-inset'
export const LIVE_KEYBOARD_TRANSITION_CSS_VAR = '--orca-live-kb-transition-duration'

const coordinateSchema = z.number().finite().min(0).max(BRIDGE_MAX_SAFE_AREA_INSET)

export const BridgeChatDismissZoneSchema = z
  .object({ composerTop: coordinateSchema, composerHeight: coordinateSchema })
  .refine((zone) => zone.composerTop > 0 && zone.composerHeight > 0)

export type BridgeChatDismissZone = z.infer<typeof BridgeChatDismissZoneSchema>

export const BRIDGE_CHAT_DISMISS_ZONE_NOTIFY_FIELDS = {
  type: z.literal('notify'),
  name: z.literal(BRIDGE_CHAT_DISMISS_ZONE_NOTIFY),
  zone: BridgeChatDismissZoneSchema.nullable()
} as const

export function sameChatDismissZone(
  a: BridgeChatDismissZone | null,
  b: BridgeChatDismissZone | null
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.composerTop === b.composerTop &&
      a.composerHeight === b.composerHeight)
  )
}

/** Clamps and rounds measured composer bar bounds in shell CSS px; returns null when invalid or off-screen. */
export function normalizeChatDismissZone(
  raw: { readonly composerTop: number; readonly composerHeight: number } | null | undefined,
  viewportHeight?: number
): BridgeChatDismissZone | null {
  if (!raw || !Number.isFinite(raw.composerTop) || !Number.isFinite(raw.composerHeight)) {
    return null
  }
  const maxY =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? Math.min(viewportHeight, BRIDGE_MAX_SAFE_AREA_INSET)
      : BRIDGE_MAX_SAFE_AREA_INSET
  const clampedTop = Math.min(maxY, Math.max(0, raw.composerTop))
  const clampedHeight = Math.min(Math.max(0, maxY - clampedTop), Math.max(0, raw.composerHeight))
  const composerTop = Math.round(clampedTop * 2) / 2
  const composerHeight = Math.min(Math.round(clampedHeight * 2) / 2, BRIDGE_MAX_SAFE_AREA_INSET)
  return composerTop > 0 && composerHeight > 0 && composerTop <= BRIDGE_MAX_SAFE_AREA_INSET
    ? { composerTop, composerHeight }
    : null
}

export type DomRectLike = {
  readonly top: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

/** Computes visible composer bar dismiss-zone bounds in shell CSS px, excluding trays/queues above it. */
export function measureChatDismissZone(args: {
  readonly barRect: DomRectLike | null
  readonly insetRect?: DomRectLike | null
  readonly clipRect?: DomRectLike | null
  readonly viewportHeight: number
}): BridgeChatDismissZone | null {
  const { barRect, insetRect, clipRect, viewportHeight } = args
  if (!barRect || barRect.width <= 0 || barRect.height <= 0 || viewportHeight <= 0) {
    return null
  }
  const clipTop = clipRect ? Math.max(0, clipRect.top) : 0
  const clipBottom = clipRect ? Math.min(viewportHeight, clipRect.bottom) : viewportHeight
  const visibleTop = Math.max(clipTop, barRect.top)
  if (Math.min(clipBottom, barRect.bottom) <= visibleTop) {
    return null
  }
  // Include composerInset bottom margin down to the keyboard edge so pickup starts at the bar's top edge.
  const rawBottom =
    insetRect && insetRect.height > 0 ? Math.max(barRect.bottom, insetRect.bottom) : barRect.bottom
  const visibleBottom = Math.min(clipBottom, rawBottom)
  return normalizeChatDismissZone(
    { composerTop: visibleTop, composerHeight: Math.max(0, visibleBottom - visibleTop) },
    viewportHeight
  )
}

export function isInteractiveKeyboardDragActive(): boolean {
  return Reflect.get(globalThis, '__orcaInteractiveKeyboardDrag') === true
}

const dragSettledListeners = new Set<() => void>()

export function subscribeInteractiveKeyboardDragSettled(listener: () => void): () => void {
  dragSettledListeners.add(listener)
  if (dragSettledListeners.size === 1) {
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDragSettled', () => {
      for (const notify of dragSettledListeners) {
        notify()
      }
    })
  }
  return () => {
    dragSettledListeners.delete(listener)
    if (dragSettledListeners.size === 0) {
      Reflect.deleteProperty(globalThis, '__orcaInteractiveKeyboardDragSettled')
    }
  }
}

export type PageChatDismissZoneClaims = {
  readonly set: (zone: BridgeChatDismissZone | null) => void
  readonly reassert: () => void
  readonly clear: () => void
}

/** Holds the page's active dismiss zone so repeated `init` reasserts it and `close` clears it. */
export function createPageChatDismissZoneClaims(
  publish: (zone: BridgeChatDismissZone | null) => void
): PageChatDismissZoneClaims {
  let held: BridgeChatDismissZone | null = null
  return {
    set: (zone) => {
      if (!sameChatDismissZone(held, zone)) {
        held = zone
        publish(zone)
      }
    },
    reassert: () => {
      if (held !== null) {
        publish(held)
      }
    },
    clear: () => {
      held = null
    }
  }
}

type ChatDismissZonePublisher = (zone: BridgeChatDismissZone | null) => void

let activePublisher: ChatDismissZonePublisher | null = null
let activeOwner: symbol | null = null
let activeZone: BridgeChatDismissZone | null = null

export function publishChatDismissZonePublisher(publisher: ChatDismissZonePublisher | null): void {
  activePublisher = publisher
  if (publisher !== null && activeZone !== null) {
    publisher(activeZone)
  }
}

/** Publishes a composer's dismiss zone while tracking ownership so an inactive chat cannot clear an active one. */
export function reportChatDismissZone(owner: symbol, zone: BridgeChatDismissZone | null): void {
  if (zone === null) {
    if (activeOwner === owner) {
      activeOwner = null
      if (activeZone !== null) {
        activeZone = null
        activePublisher?.(null)
      }
    }
    return
  }
  activeOwner = owner
  if (!sameChatDismissZone(activeZone, zone)) {
    activeZone = zone
    activePublisher?.(zone)
  }
}
