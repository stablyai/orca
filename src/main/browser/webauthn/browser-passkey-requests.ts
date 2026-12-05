import {
  ipcMain,
  type IpcMainEvent,
  type WebContents,
  type WebFrameMain,
  webFrameMain
} from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  BROWSER_PASSKEY_REQUEST_CHANGED_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL,
  type BrowserPasskeyRequestChangedEvent,
  type BrowserPasskeyRequestNotice
} from '../../../shared/browser/prompts/browser-passkey-request'
import type { BrowserPasskeyRequest } from '../../../shared/browser/runtime/runtime-browser-contracts'

export type BrowserPasskeyRendererContext = {
  browserPageId: string
  renderer: WebContents
}

type PublishedPasskeyNotice = {
  renderer: WebContents
  origin: string
  requestId: number
}

// Frames waiting on a passkey request, by guest WebContents id and frame tree node.
const pendingFramesByGuest = new Map<number, Map<number, WebFrameMain>>()
const pageIdByGuestId = new Map<number, string>()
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

// A removed iframe never reports that its request settled.
function pruneRemovedFrames(frames: Map<number, WebFrameMain>): void {
  for (const [node, frame] of frames) {
    if (frame.isDestroyed() || frame.detached) {
      frames.delete(node)
    }
  }
}

function livePendingFrames(webContentsId: number): WebFrameMain[] {
  const frames = pendingFramesByGuest.get(webContentsId)
  if (!frames) {
    return []
  }
  pruneRemovedFrames(frames)
  return [...frames.values()]
}

function findActiveNoticeForPage(
  browserPageId: string,
  knownGuest?: { guestId: number; context: BrowserPasskeyRendererContext }
): { renderer: WebContents; origin: string } | null {
  for (const guestId of pendingFramesByGuest.keys()) {
    const context =
      knownGuest && knownGuest.guestId === guestId
        ? knownGuest.context
        : resolveRendererContext(guestId)
    if (!context || context.browserPageId !== browserPageId) {
      continue
    }
    const [frame] = livePendingFrames(guestId)
    if (frame) {
      return { renderer: context.renderer, origin: frame.origin }
    }
  }
  return null
}

function syncRendererNoticeForPage(
  browserPageId: string,
  knownGuest?: { guestId: number; context: BrowserPasskeyRendererContext }
): void {
  // Windows hands passkey requests to native Windows Hello, so no unsupported-passkey banner is needed.
  if (supportsSystemPasskeys()) {
    return
  }
  const active = findActiveNoticeForPage(browserPageId, knownGuest)
  const published = publishedByPageId.get(browserPageId)
  if (active) {
    if (
      published &&
      published.origin === active.origin &&
      published.renderer.id === active.renderer.id
    ) {
      return
    }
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
  const previousPageId = pageIdByGuestId.get(guestId)
  // Only guests that asked for a passkey are tracked; their destroy listener drops the entry.
  if (!previousPageId && !pendingFramesByGuest.has(guestId)) {
    return
  }
  const context = explicitContext === undefined ? resolveRendererContext(guestId) : explicitContext
  if (context) {
    pageIdByGuestId.set(guestId, context.browserPageId)
    if (previousPageId && previousPageId !== context.browserPageId) {
      syncRendererNoticeForPage(previousPageId)
    }
    syncRendererNoticeForPage(context.browserPageId, { guestId, context })
    return
  }
  if (previousPageId) {
    pageIdByGuestId.delete(guestId)
    syncRendererNoticeForPage(previousPageId)
  }
}

function framesOf(guest: WebContents): Map<number, WebFrameMain> {
  const existing = pendingFramesByGuest.get(guest.id)
  if (existing) {
    return existing
  }
  const frames = new Map<number, WebFrameMain>()
  pendingFramesByGuest.set(guest.id, frames)
  // A new document can't inherit the old one's request; a new top document replaces every frame.
  guest.on(
    'did-frame-navigate',
    (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
      if (isMainFrame) {
        if (frames.size === 0) {
          return
        }
        frames.clear()
        syncRendererNoticeForGuest(guest.id)
        return
      }
      if (frames.size === 0) {
        return
      }
      const navigated = webFrameMain.fromId(processId, routingId)
      if (navigated && frames.delete(navigated.frameTreeNodeId)) {
        syncRendererNoticeForGuest(guest.id)
      }
    }
  )
  guest.on('render-process-gone', () => {
    if (frames.size === 0) {
      return
    }
    frames.clear()
    syncRendererNoticeForGuest(guest.id)
  })
  guest.once('destroyed', () => {
    pendingFramesByGuest.delete(guest.id)
    syncRendererNoticeForGuest(guest.id, null)
    pageIdByGuestId.delete(guest.id)
  })
  return frames
}

function onPendingChanged(event: IpcMainEvent, pending: unknown): void {
  if (typeof pending !== 'boolean') {
    return
  }
  const frame = event.senderFrame
  const frames =
    pending && frame ? framesOf(event.sender) : pendingFramesByGuest.get(event.sender.id)
  if (!frames) {
    return
  }
  pruneRemovedFrames(frames)
  // A frame reporting while it is torn down has no senderFrame; the prune above dropped it.
  if (!frame) {
    syncRendererNoticeForGuest(event.sender.id)
    return
  }
  if (pending) {
    frames.set(frame.frameTreeNodeId, frame)
  } else {
    frames.delete(frame.frameTreeNodeId)
  }
  syncRendererNoticeForGuest(event.sender.id)
}

/** Receives what every watched page reports; once per app. */
export function listenForBrowserPasskeyRequests(options?: {
  resolveRendererContext?: (guestId: number) => BrowserPasskeyRendererContext | null
  supportsSystemPasskeys?: () => boolean
  onCancelPage?: (browserPageId: string) => void
}): void {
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
  const published = publishedByPageId.get(browserPageId)
  if (!published) {
    return
  }
  publishedByPageId.delete(browserPageId)
  sendPasskeyNotice(published.renderer, browserPageId, null)
}

/** The origin of a frame on this page that is waiting on a passkey request, if any. */
export function getBrowserPasskeyRequest(webContentsId: number): BrowserPasskeyRequest | undefined {
  const [frame] = livePendingFrames(webContentsId)
  return frame ? { origin: frame.origin } : undefined
}

/** Rejects the page's pending passkey requests as cancelled; false when none was pending. */
export function cancelBrowserPasskeyRequests(webContentsId: number): boolean {
  const frames = livePendingFrames(webContentsId)
  for (const frame of frames) {
    frame.send(BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL)
  }
  return frames.length > 0
}

/** Cancels pending passkey requests across the tab and any popup guests owned by the page. */
export function cancelBrowserPasskeyRequestsForPage(
  sender: WebContents,
  browserPageId: string
): boolean {
  if (typeof browserPageId !== 'string' || browserPageId.length === 0) {
    return false
  }
  let cancelled = false
  let ownedBySender = publishedByPageId.get(browserPageId)?.renderer.id === sender.id
  for (const guestId of pendingFramesByGuest.keys()) {
    const context = resolveRendererContext(guestId)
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
    syncRendererNoticeForPage(browserPageId)
  }
  return cancelled
}
