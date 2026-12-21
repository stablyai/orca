import * as z from 'zod'
import { BRIDGE_CHAT_DISMISS_ZONE_GRANT } from '../protocol/bridge-frame-fields'
import { BRIDGE_MAX_SAFE_AREA_INSET } from './bridge-safe-area-insets'

export const BRIDGE_CHAT_DISMISS_ZONE_NOTIFY = 'chatDismissZone'
export const LIVE_KEYBOARD_INSET_CSS_VAR = '--orca-live-kb-inset'
export const LIVE_KEYBOARD_TRANSITION_CSS_VAR = '--orca-live-kb-transition-duration'

const coord = z.number().finite().min(0).max(BRIDGE_MAX_SAFE_AREA_INSET)
export const BridgeChatDismissZoneSchema = z
  .object({ composerTop: coord, composerHeight: coord })
  .refine((z) => z.composerTop > 0 && z.composerHeight > 0)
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
  (a !== null &&
    b !== null &&
    a.composerTop === b.composerTop &&
    a.composerHeight === b.composerHeight)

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
  const top = Math.min(maxY, Math.max(0, raw.composerTop))
  const composerTop = Math.round(top * 2) / 2
  const composerHeight = Math.min(
    Math.round(Math.min(Math.max(0, maxY - top), Math.max(0, raw.composerHeight)) * 2) / 2,
    BRIDGE_MAX_SAFE_AREA_INSET
  )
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
  const clipBottom = clipRect ? Math.min(viewportHeight, clipRect.bottom) : viewportHeight
  const visibleTop = Math.max(clipRect ? Math.max(0, clipRect.top) : 0, barRect.top)
  if (Math.min(clipBottom, barRect.bottom) <= visibleTop) {
    return null
  }
  const rawBottom =
    insetRect && insetRect.height > 0 ? Math.max(barRect.bottom, insetRect.bottom) : barRect.bottom
  return normalizeChatDismissZone(
    {
      composerTop: visibleTop,
      composerHeight: Math.max(0, Math.min(clipBottom, rawBottom) - visibleTop)
    },
    viewportHeight
  )
}

export const isInteractiveKeyboardDragActive = (): boolean =>
  Reflect.get(globalThis, '__orcaInteractiveKeyboardDrag') === true

const dragSettledListeners = new Set<() => void>()

export function subscribeInteractiveKeyboardDragSettled(listener: () => void): () => void {
  dragSettledListeners.add(listener)
  if (dragSettledListeners.size === 1) {
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDragSettled', () => {
      dragSettledListeners.forEach((notify) => notify())
    })
  }
  return () => {
    dragSettledListeners.delete(listener)
    if (dragSettledListeners.size === 0) {
      Reflect.deleteProperty(globalThis, '__orcaInteractiveKeyboardDragSettled')
    }
  }
}

export function freezeDuringInteractiveKeyboardDrag(
  run: () => void,
  onlyIfDeferred = false
): { readonly run: () => void; readonly active: () => boolean; readonly dispose: () => void } {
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

export type PageChatDismissZoneClaims = {
  readonly set: (zone: BridgeChatDismissZone | null) => void
  readonly noteReady: () => void
  readonly acceptInit: (sessionId: string) => void
  readonly clear: () => void
}

export function createPageChatDismissZoneClaims(
  publish: (zone: BridgeChatDismissZone | null) => void,
  hasGrant: (name: string) => boolean
): PageChatDismissZoneClaims {
  let held: BridgeChatDismissZone | null = null
  let pendingReady = false
  let lastSessionId: string | null = null
  let lastGranted = false
  return {
    set: (zone) => {
      if (!sameChatDismissZone(held, zone)) {
        held = zone
        publish(zone)
      }
    },
    noteReady: () => {
      pendingReady = true
    },
    acceptInit: (sessionId) => {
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
      held = null
      pendingReady = false
      lastSessionId = null
      lastGranted = false
    }
  }
}

type ChatDismissZonePublisher = (zone: BridgeChatDismissZone | null) => void

let activePublisher: ChatDismissZonePublisher | null = null
let activeOwner: symbol | null = null
let activeZone: BridgeChatDismissZone | null = null

export const hasChatDismissZonePublisher = (): boolean => activePublisher !== null

export function publishChatDismissZonePublisher(publisher: ChatDismissZonePublisher | null): void {
  activePublisher = publisher
  if (publisher !== null && activeZone !== null) {
    publisher(activeZone)
  }
}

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
