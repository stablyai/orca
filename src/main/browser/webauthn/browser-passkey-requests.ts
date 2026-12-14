import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL,
  type BrowserPasskeyRequestChangedEvent,
  type BrowserPasskeyRequestNotice
} from '../../../shared/browser/prompts/browser-passkey-request'
import type { BrowserPasskeyRequest } from '../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserPasskeyPendingGuestIndex } from './browser-passkey-guest-index'
import { BrowserPasskeyNoticeThrottle } from './browser-passkey-notice-throttle'

export type BrowserPasskeyRendererContext = {
  browserPageId: string
  renderer: WebContents
}

type PublishedPasskeyNotice = {
  renderer: WebContents
  origin: string
  requestId: number
}

const pendingGuests = new BrowserPasskeyPendingGuestIndex()
const noticeThrottle = new BrowserPasskeyNoticeThrottle()
const publishedByPageId = new Map<string, PublishedPasskeyNotice>()

let nextPasskeyRequestId = 1
let resolveRendererContext: (guestId: number) => BrowserPasskeyRendererContext | null = () => null
let supportsSystemPasskeys: () => boolean = () => process.platform === 'win32'
let onCancelPage: ((browserPageId: string) => void) | null = null

function sendPasskeyNotice(
  renderer: WebContents,
  browserPageId: string,
  request: BrowserPasskeyRequestNotice | null
): void {
  try {
    if (renderer.isDestroyed()) {
      return
    }
    const payload: BrowserPasskeyRequestChangedEvent = { browserPageId, request }
    renderer.send(BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL, payload)
  } catch {
    // Renderer may be destroyed between the check and send.
  }
}

function findActiveNoticeForPage(
  browserPageId: string,
  knownGuest?: { guestId: number; context: BrowserPasskeyRendererContext }
): { renderer: WebContents; origin: string } | null {
  if (knownGuest && knownGuest.context.browserPageId === browserPageId) {
    const [frame] = pendingGuests.liveFrames(knownGuest.guestId)
    if (frame) {
      return { renderer: knownGuest.context.renderer, origin: frame.origin }
    }
    pendingGuests.setGuestPage(knownGuest.guestId, null)
  }
  for (const guestId of pendingGuests.candidateGuestIdsForPage(browserPageId)) {
    if (knownGuest && guestId === knownGuest.guestId) {
      continue
    }
    const [frame] = pendingGuests.liveFrames(guestId)
    if (!frame) {
      pendingGuests.setGuestPage(guestId, null)
      continue
    }
    const context = resolveRendererContext(guestId)
    pendingGuests.setGuestPage(guestId, context?.browserPageId ?? null)
    if (!context || context.browserPageId !== browserPageId) {
      continue
    }
    return { renderer: context.renderer, origin: frame.origin }
  }
  return null
}

function flushPendingNoticeSync(browserPageId: string): void {
  if (noticeThrottle.takePendingTimer(browserPageId)) {
    syncRendererNoticeForPage(browserPageId, undefined, { immediate: true })
  }
}

function syncRendererNoticeForPage(
  browserPageId: string,
  knownGuest?: { guestId: number; context: BrowserPasskeyRendererContext },
  options?: { immediate?: boolean; fromTimer?: boolean }
): void {
  // Windows hands passkey requests to native Windows Hello, so no unsupported-passkey banner is needed.
  if (supportsSystemPasskeys()) {
    return
  }
  if (noticeThrottle.hasPendingTimer(browserPageId) && !options?.immediate && !options?.fromTimer) {
    return
  }
  const active = findActiveNoticeForPage(browserPageId, knownGuest)
  const published = publishedByPageId.get(browserPageId)
  const unchanged = active
    ? Boolean(
        published &&
        published.origin === active.origin &&
        published.renderer.id === active.renderer.id
      )
    : !published
  if (unchanged) {
    if (options?.fromTimer && !active && !published) {
      noticeThrottle.clear(browserPageId)
    }
    return
  }
  if (
    noticeThrottle.deferIfThrottled(
      browserPageId,
      () => syncRendererNoticeForPage(browserPageId, undefined, { fromTimer: true }),
      options
    )
  ) {
    return
  }

  if (active) {
    if (published && published.renderer.id !== active.renderer.id) {
      sendPasskeyNotice(published.renderer, browserPageId, null)
    }
    const requestId = nextPasskeyRequestId++
    publishedByPageId.set(browserPageId, {
      renderer: active.renderer,
      origin: active.origin,
      requestId
    })
    sendPasskeyNotice(active.renderer, browserPageId, {
      requestId,
      origin: active.origin
    })
    return
  }
  if (published) {
    publishedByPageId.delete(browserPageId)
    sendPasskeyNotice(published.renderer, browserPageId, null)
  }
}

function syncRendererNoticeForGuest(
  guestId: number,
  explicitContext?: BrowserPasskeyRendererContext | null
): void {
  const previousPageId = pendingGuests.getMappedPageId(guestId)
  const hasPending = pendingGuests.getLiveFramesMap(guestId) !== undefined
  // Only guests with active pending frames (or clearing a previously published page) are synced.
  if (!previousPageId && !hasPending) {
    pendingGuests.dropUnmapped(guestId)
    return
  }
  const context = explicitContext === undefined ? resolveRendererContext(guestId) : explicitContext
  if (context) {
    pendingGuests.setGuestPage(guestId, hasPending ? context.browserPageId : null)
    if (previousPageId && previousPageId !== context.browserPageId) {
      syncRendererNoticeForPage(previousPageId)
    }
    syncRendererNoticeForPage(context.browserPageId, hasPending ? { guestId, context } : undefined)
    return
  }
  pendingGuests.setGuestPage(guestId, null)
  if (previousPageId) {
    syncRendererNoticeForPage(previousPageId)
  }
}

function onPendingChanged(event: IpcMainEvent, pending: unknown): void {
  if (typeof pending !== 'boolean') {
    return
  }
  const guestId = event.sender.id
  const frame = event.senderFrame
  const frames =
    pending && frame
      ? pendingGuests.getOrCreateFramesMap(event.sender, (id, destroyed) =>
          syncRendererNoticeForGuest(id, destroyed ? null : undefined)
        )
      : pendingGuests.getRawFramesMap(guestId)
  if (!frames) {
    syncRendererNoticeForGuest(guestId)
    return
  }
  pendingGuests.pruneRemovedFrames(frames)
  // A frame reporting while it is torn down has no senderFrame; the prune above dropped it.
  if (!frame) {
    pendingGuests.dropIfEmpty(guestId, frames)
    syncRendererNoticeForGuest(guestId)
    return
  }
  if (pending) {
    frames.set(frame.frameTreeNodeId, frame)
  } else {
    frames.delete(frame.frameTreeNodeId)
    pendingGuests.dropIfEmpty(guestId, frames)
  }
  syncRendererNoticeForGuest(guestId)
}

/** Receives what every watched page reports; once per app. */
export function listenForBrowserPasskeyRequests(options?: {
  resolveRendererContext?: (guestId: number) => BrowserPasskeyRendererContext | null
  supportsSystemPasskeys?: () => boolean
  onCancelPage?: (browserPageId: string) => void
}): void {
  noticeThrottle.clearAll()
  if (options?.resolveRendererContext) {
    resolveRendererContext = options.resolveRendererContext
  }
  if (options?.supportsSystemPasskeys) {
    supportsSystemPasskeys = options.supportsSystemPasskeys
  }
  if (options?.onCancelPage) {
    onCancelPage = options.onCancelPage
  }
  ipcMain.removeListener(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, onPendingChanged)
  ipcMain.on(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, onPendingChanged)
}

/** Syncs any passkey request that started before the guest registered with its renderer. */
export function syncBrowserPasskeyRequestForGuest(
  webContentsId: number,
  context: BrowserPasskeyRendererContext | null
): void {
  syncRendererNoticeForGuest(webContentsId, context)
}

/** Clears any published passkey banner when a logical page unregisters or closes. */
export function clearBrowserPasskeyRequestForPage(browserPageId: string): void {
  noticeThrottle.clear(browserPageId)
  const published = publishedByPageId.get(browserPageId)
  if (!published) {
    return
  }
  publishedByPageId.delete(browserPageId)
  sendPasskeyNotice(published.renderer, browserPageId, null)
}

/** Replays active passkey notices owned by this renderer so a reattached bridge stays hydrated. */
export function listBrowserPasskeyRequestsForRenderer(
  renderer: WebContents
): BrowserPasskeyRequestChangedEvent[] {
  if (supportsSystemPasskeys() || renderer.isDestroyed()) {
    return []
  }
  for (const browserPageId of noticeThrottle.pendingPageIds()) {
    const publishedOwner = publishedByPageId.get(browserPageId)?.renderer.id
    const activeOwner = findActiveNoticeForPage(browserPageId)?.renderer.id
    if (publishedOwner === renderer.id || activeOwner === renderer.id) {
      flushPendingNoticeSync(browserPageId)
    }
  }
  const notices: BrowserPasskeyRequestChangedEvent[] = []
  for (const [browserPageId, published] of Array.from(publishedByPageId.entries())) {
    if (published.renderer.id !== renderer.id) {
      continue
    }
    syncRendererNoticeForPage(browserPageId, undefined, { immediate: true })
    const live = publishedByPageId.get(browserPageId)
    if (live && live.renderer.id === renderer.id) {
      notices.push({
        browserPageId,
        request: { requestId: live.requestId, origin: live.origin }
      })
    }
  }
  return notices
}

/** The origin of a frame on this page that is waiting on a passkey request, if any. */
export function getBrowserPasskeyRequest(webContentsId: number): BrowserPasskeyRequest | undefined {
  const [frame] = pendingGuests.liveFrames(webContentsId)
  return frame ? { origin: frame.origin } : undefined
}

/** Rejects the page's pending passkey requests as cancelled; false when none was pending. */
export function cancelBrowserPasskeyRequests(webContentsId: number): boolean {
  const frames = pendingGuests.liveFrames(webContentsId)
  for (const frame of frames) {
    frame.send(BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL)
  }
  return frames.length > 0
}

/** Cancels pending passkey requests across the tab and any popup guests owned by the page. */
export function cancelBrowserPasskeyRequestsForPage(
  sender: WebContents,
  browserPageId: string,
  requestId?: number
): boolean {
  if (typeof browserPageId !== 'string' || browserPageId.length === 0) {
    return false
  }
  if (requestId !== undefined && (!Number.isSafeInteger(requestId) || requestId <= 0)) {
    return false
  }
  flushPendingNoticeSync(browserPageId)
  const published = publishedByPageId.get(browserPageId)
  if (requestId !== undefined) {
    if (!published || published.renderer.id !== sender.id || published.requestId !== requestId) {
      return false
    }
  }
  let cancelled = false
  let ownedBySender = published?.renderer.id === sender.id
  for (const guestId of pendingGuests.candidateGuestIdsForPage(browserPageId)) {
    const context = resolveRendererContext(guestId)
    pendingGuests.setGuestPage(guestId, context?.browserPageId ?? null)
    if (!context || context.browserPageId !== browserPageId || context.renderer.id !== sender.id) {
      continue
    }
    ownedBySender = true
    if (cancelBrowserPasskeyRequests(guestId)) {
      cancelled = true
    }
  }
  if (ownedBySender) {
    onCancelPage?.(browserPageId)
    syncRendererNoticeForPage(browserPageId, undefined, { immediate: true })
  }
  return cancelled
}
