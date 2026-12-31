import type { NotificationSettings } from '#shared/notifications/notification-settings-types'
import type {
  ConversationReference,
  ConversationReferenceCreate,
  ConversationReferenceRead,
  ConversationReferencePage
} from '#shared/conversation-reference'

/** Optional desktop facilities for runtime hosts, addressed by window id with plain data so a host outside Electron main can supply them.
 * Node hosts legitimately lack these; terminal creation uses background spawn without a window (#10333), and notifications route to paired clients. */

/** A renderer request answered on `replyChannel`; the host adds the `requestId` the reply must echo. */
export type RendererRequest = {
  channel: string
  replyChannel: string
  payload: object
  timeoutMs: number
  timeoutMessage: string
  signal?: AbortSignal
  abortMessage?: string
}

export type RendererReply = { requestId: string }

export type DesktopNotificationSound = {
  id: NotificationSettings['customSoundId']
  volume: number
}

export type ConversationReferenceForwardOptions = {
  /** Paired remote callers may only reach this desktop's own WSL hosts, never unrelated paired servers. */
  ownWslHostsOnly?: boolean
  signal?: AbortSignal
}

export type RuntimeDesktopSurface = {
  /** Headless hosts retain the formatter's English defaults. */
  translateNotification?(key: string, fallback: string, values?: Record<string, unknown>): string
  /** This machine's own idle state; undefined is unknown. Absent on hosts with no desktop. */
  isAwayForMobileNotifications?(): boolean | undefined
  /** A separate desktop process can answer only asynchronously. */
  requestDesktopAway?(signal: AbortSignal): Promise<boolean | undefined>
  /** Show a native notification. Returns false when the host cannot, so callers can say so.
   *  `sound` is the one chosen in Settings; a host that can play it mutes the banner's OS tone. */
  showNotification(input: {
    id?: string
    title: string
    body: string
    sound?: DesktopNotificationSound
    /** What a click opens, as on phones: a chat, or with `botId` that bot's item or home. */
    worktreeId?: string
    paneKey?: string
    botId?: string
  }): boolean
  /** Takes down a bot item's banners; on macOS also those from before a restart, only `ids` when given. */
  removeNotifications?(paneKey: string, ids?: readonly string[]): void
  /** Sends to every open renderer window. Absent where there is no desktop. */
  sendToRenderers?(channel: string, payload: unknown): void
  /** Whether this window is open; its renderer may already be gone during teardown. */
  hasWindow(windowId: number): boolean
  /** Whether this window is open and its renderer is alive. */
  hasLiveRenderer(windowId: number): boolean
  /** False when the window or its renderer is gone. */
  sendToWindow(windowId: number, channel: string, payload: unknown): boolean
  /** Only a reply from the window's own renderer settles it; rejects on timeout, abort, or when the window or renderer goes away. */
  requestRenderer<T extends RendererReply>(windowId: number, request: RendererRequest): Promise<T>
  /** Keeps the window's renderer publishing while hidden until the returned release runs. */
  holdRendererPublication?(windowId: number): () => void
  /** Keeps this machine's display on until the returned release runs, as Chromium does while a page is captured. */
  holdDisplayAwake?(): () => void
  /** This machine's screen: locked, or idle long enough that its display may have slept. */
  readScreenState?(): 'active' | 'idle' | 'locked'
  /** Calls `listener` when this machine's screen locks, until the returned stop runs. */
  onScreenLocked?(listener: () => void): () => void
  /** The open window's id for a window-ownership key (`main` or a secondary window's); absent on Node hosts. */
  windowIdOfKey?(windowKey: string): number | null
  /** True when `windowId`'s renderer is already accepting browser tab IPC requests. */
  isBrowserTabsReady?(windowId: number): boolean
  /** Resolves once `windowId`'s renderer accepts browser tab IPC requests (or false if closed or timed out). */
  whenBrowserTabsReady?(windowId: number, timeoutMs: number): Promise<boolean>
  /** The window's renderer id, which browser page retention records as a page's creator. */
  rendererIdOfWindow?(windowId: number): number | null
  /** Whether the window holding this renderer is shown; absent on Node hosts, which have no resource view. */
  isResourceViewVisible?(rendererId: number): boolean
  /** Browser guest compositor density; offscreen hosts default to 1. */
  browserGuestDeviceScaleFactor?(guestId: number): number
  watchBrowserGuestDeviceScaleFactor?(guestId: number, listener: () => void): () => void
  /** Re-encodes as a PNG fitting `maxEdge`; null if undecodable. Absent on Node hosts. */
  encodeRepoIconPng?(bytes: Uint8Array, maxEdge: number): Uint8Array | null
  /** A GET on the page's own browser session, so the icon leaves by the page's route; null without a live guest here. */
  browserTabFaviconFetch?(
    browserPageId: string
  ): ((url: string, init: RequestInit) => Promise<Response>) | null
  /** Desktop-owned connections can read references on their paired source hosts. */
  forwardConversationReference?(
    method: 'conversation.read',
    request: ConversationReferenceRead,
    options?: ConversationReferenceForwardOptions
  ): Promise<ConversationReferencePage>
  forwardConversationReferenceCreate?(
    request: ConversationReferenceCreate,
    options?: ConversationReferenceForwardOptions
  ): Promise<ConversationReference>
}

const inertDesktopSurface: RuntimeDesktopSurface = {
  showNotification: () => false,
  hasWindow: () => false,
  hasLiveRenderer: () => false,
  sendToWindow: () => false,
  requestRenderer: () => Promise.reject(new Error('No renderer window available'))
}

let current: RuntimeDesktopSurface = inertDesktopSurface
let gate: ((surface: RuntimeDesktopSurface) => RuntimeDesktopSurface) | null = null
let gated: { raw: RuntimeDesktopSurface; surface: RuntimeDesktopSurface } | null = null

export function setRuntimeDesktopSurface(surface: RuntimeDesktopSurface | null): void {
  current = surface ?? inertDesktopSurface
}

/** The runtime holding the window puts its sends behind its window-relay guard. */
export function setRuntimeDesktopSurfaceGate(
  next: ((surface: RuntimeDesktopSurface) => RuntimeDesktopSurface) | null
): void {
  gate = next
  gated = null
}

export function getRuntimeDesktopSurface(): RuntimeDesktopSurface {
  if (!gate) {
    return current
  }
  if (gated?.raw !== current) {
    gated = { raw: current, surface: gate(current) }
  }
  return gated.surface
}
