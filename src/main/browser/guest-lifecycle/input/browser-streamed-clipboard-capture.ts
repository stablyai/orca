import type { IpcMainInvokeEvent, WebContents } from 'electron'
import {
  isAllowedStreamedClipboardFrameUrl,
  readStreamedBrowserClipboardText
} from '../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
import { listBrowserRouteGuestPopups } from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  isAgentRpcCaller,
  type RpcCallerIdentity
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import { isBrowserEngineSidecarLaunch } from '../../../runtime/rpc/callers/browser-engine-sidecar-launch'

// Matches Chromium's 5 s transient activation window for async copy handlers and ClipboardItem blobs.
export const STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS = 4_500
export type StreamedBrowserClipboardCaptureOption = true | string
export type BrowserClipboardViewer = { pairedDeviceId: string; write: (text: string) => void }
export type StreamedBrowserClipboardCaptureHandle = {
  result: () => { clipboardText?: string }
  close: (options?: { grantAsyncCredit?: boolean }) => void
}
type Cap = {
  guest: WebContents
  deviceId: string | null
  epoch: number
  token: number
  text?: string
  handled: boolean
  flushed: boolean
  dialogOpened: boolean
}
type Credit = { deviceId: string; at: number; epoch: number; token: number }

const captures = new Map<number, Cap>()
const credits = new Map<number, Credit>()
const epochs = new Map<number, number>()
const viewers = new Map<number, Set<BrowserClipboardViewer>>()
const watched = new WeakSet<WebContents>()
let presence: ((id: number, hasViewers: boolean) => void) | null = null
let nextToken = 1

export const setBrowserClipboardViewerPresenceListener = (
  fn: ((id: number, hasViewers: boolean) => void) | null
): void => void (presence = fn)
export const hasBrowserClipboardViewers = (id: number): boolean => (viewers.get(id)?.size ?? 0) > 0
const latestViewer = (id: number, devId: string): BrowserClipboardViewer | null =>
  [...(viewers.get(id) ?? [])].findLast((v) => v.pairedDeviceId === devId) ?? null
const flushToViewer = (id: number, cap: Cap, text: string): boolean => {
  const v = !cap.flushed && cap.deviceId ? latestViewer(id, cap.deviceId) : null
  if (!v) {
    return false
  }
  cap.flushed = true
  credits.delete(id)
  try {
    v.write(text)
  } catch {}
  return true
}
const activePersonDeviceId = (): string | null => {
  const c = getActiveRpcCaller()
  return c?.kind === 'paired-device' && !isAgentRpcCaller(c) ? c.deviceId : null
}

export const clearStreamedBrowserClipboardCredit = (id: number, keepId?: string | null): void => {
  if (!keepId || credits.get(id)?.deviceId !== keepId) {
    credits.delete(id)
  }
}
export const clearStreamedBrowserClipboardCreditOnAgentWithdraw = (
  guestIds: Iterable<number | null>,
  ownerTabId?: string | null,
  resolveTabId?: (guestId: number) => string | null
): void => {
  if (isBrowserEngineSidecarLaunch()) {
    return
  }
  const popups =
    ownerTabId && resolveTabId
      ? listBrowserRouteGuestPopups().filter((p) => resolveTabId(p) === ownerTabId)
      : []
  ;[...guestIds, ...popups].forEach((id) => id !== null && credits.delete(id))
}
export const clearStreamedBrowserClipboardCreditForCaller = (
  id: number,
  personRunning: boolean
): void => clearStreamedBrowserClipboardCredit(id, personRunning ? activePersonDeviceId() : null)

export function addBrowserClipboardViewer(id: number, viewer: BrowserClipboardViewer): () => void {
  const set = viewers.get(id) ?? new Set<BrowserClipboardViewer>()
  const had = set.size > 0
  viewers.set(id, set.add(viewer))
  if (!had) {
    presence?.(id, true)
  }
  return () => {
    set.delete(viewer)
    if (set.size === 0 && viewers.get(id) === set) {
      viewers.delete(id)
      presence?.(id, false)
    }
    if (
      credits.get(id)?.deviceId === viewer.pairedDeviceId &&
      !latestViewer(id, viewer.pairedDeviceId)
    ) {
      credits.delete(id)
    }
  }
}

function watchGuestLifecycle(guest: WebContents): void {
  if (watched.has(guest)) {
    return
  }
  watched.add(guest)
  const id = guest.id
  const onNative = (): void => {
    if (!isAgentInjectingInput(guest)) {
      const cap = captures.get(id)
      if (cap) {
        cap.handled = true
        cap.text = undefined
        captures.delete(id)
      }
      credits.delete(id)
    }
  }
  guest.on('did-navigate', () => {
    epochs.set(id, (epochs.get(id) ?? 0) + 1)
    credits.delete(id)
  })
  // Native desktop input aborts active capture and clears credit, including in OOPIFs.
  guest.on('before-input-event', (_e, i) => i.type === 'keyDown' && onNative())
  guest.on(
    'before-mouse-event',
    (_e, m) => (m.type === 'mouseDown' || m.type === 'mouseUp') && onNative()
  )
  guest.once('destroyed', () => [captures, credits, epochs, viewers].forEach((m) => m.delete(id)))
}

function validCredit(
  id: number,
  now: number
): { credit: Credit; viewer: BrowserClipboardViewer } | null {
  const c = credits.get(id)
  const dt = c ? now - c.at : -1
  const v =
    c &&
    dt >= 0 &&
    dt <= STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS &&
    c.epoch === (epochs.get(id) ?? 0)
      ? latestViewer(id, c.deviceId)
      : null
  if (c && !v) {
    credits.delete(id)
  }
  return c && v ? { credit: c, viewer: v } : null
}

export function handleStreamedBrowserClipboardIpc(
  event: IpcMainInvokeEvent,
  payload: unknown,
  now: () => number = Date.now
): number | 'captured' | 'rejected' | 'unhandled' {
  const guest = event.sender
  let frameOk = false
  try {
    const f = event.senderFrame
    frameOk = Boolean(f && !f.isDestroyed() && isAllowedStreamedClipboardFrameUrl(f.url))
  } catch {}
  const id = guest?.id ?? -1
  const cap = frameOk ? captures.get(id) : undefined
  const sync = cap?.guest === guest && cap.epoch === (epochs.get(id) ?? 0)
  const match = frameOk && !sync ? validCredit(id, now()) : null
  const isObj = typeof payload === 'object' && payload !== null
  if (isObj && 'probe' in payload && payload.probe === true) {
    return sync ? (cap.flushed ? 'unhandled' : cap.token) : (match?.credit.token ?? 'unhandled')
  }
  const token =
    isObj && 'token' in payload && typeof payload.token === 'number' ? payload.token : undefined
  if (
    (!sync && !match) ||
    (token !== undefined && token !== (sync ? cap.token : match!.credit.token))
  ) {
    return 'unhandled'
  }
  const text = readStreamedBrowserClipboardText({
    clipboardText: isObj && 'text' in payload ? payload.text : payload
  })
  const status = text === undefined ? 'rejected' : 'captured'
  if (sync) {
    if (cap.flushed) {
      return 'unhandled'
    }
    cap.handled = true
    if (text !== undefined && !(cap.dialogOpened && flushToViewer(id, cap, text))) {
      cap.text = text
    }
    return status
  }
  // Single-use credit: one click cannot retry or overwrite the viewer's clipboard a second time.
  credits.delete(id)
  if (text !== undefined) {
    try {
      match!.viewer.write(text)
    } catch {}
  }
  return status
}

export function beginStreamedBrowserClipboardCapture(
  guest: WebContents,
  deviceId: string | null = null,
  now: () => number = Date.now
): StreamedBrowserClipboardCaptureHandle | undefined {
  const id = guest.id
  if (captures.has(id)) {
    return undefined
  }
  watchGuestLifecycle(guest)
  credits.delete(id)
  const epoch = epochs.get(id) ?? 0
  const token = nextToken++
  const cap: Cap = {
    guest,
    deviceId,
    epoch,
    token,
    handled: false,
    flushed: false,
    dialogOpened: false
  }
  captures.set(id, cap)
  let closed = false
  return {
    result: () => (cap.text !== undefined && !cap.flushed ? { clipboardText: cap.text } : {}),
    close: (options) => {
      if (closed) {
        return
      }
      closed = true
      if (captures.get(id) === cap) {
        captures.delete(id)
      }
      const grant =
        options?.grantAsyncCredit !== false &&
        !cap.handled &&
        !cap.flushed &&
        deviceId !== null &&
        (epochs.get(id) ?? 0) === epoch &&
        latestViewer(id, deviceId) !== null
      return grant
        ? void credits.set(id, { deviceId, at: now(), epoch, token })
        : void credits.delete(id)
    }
  }
}

export const resolveViewerClipboardCapture = (
  p: { captureClipboard?: true; clipboardViewerId?: string },
  caller: RpcCallerIdentity | undefined
): StreamedBrowserClipboardCaptureOption | undefined =>
  p.captureClipboard !== true
    ? undefined
    : isBrowserEngineSidecarLaunch()
      ? p.clipboardViewerId || true
      : caller && !isAgentRpcCaller(caller)
        ? true
        : undefined

export const beginActiveViewerClipboardCapture = (
  guest: WebContents,
  capture?: StreamedBrowserClipboardCaptureOption
): StreamedBrowserClipboardCaptureHandle | undefined =>
  capture
    ? beginStreamedBrowserClipboardCapture(
        guest,
        typeof capture === 'string' && isBrowserEngineSidecarLaunch()
          ? capture
          : activePersonDeviceId()
      )
    : undefined

export const clearInertPointerClipboardCredit = (
  id: number,
  type: string,
  person: boolean
): void => {
  if ((type === 'mouseMoved' || type === 'mouseWheel') && !isBrowserEngineSidecarLaunch()) {
    clearStreamedBrowserClipboardCreditForCaller(id, person)
  }
}

export async function runWithViewerClipboardCapture<T extends object>(
  guest: WebContents,
  capture: StreamedBrowserClipboardCaptureOption | undefined,
  run: () => Promise<T>
): Promise<T> {
  const clip = beginActiveViewerClipboardCapture(guest, capture)
  let ok = false
  try {
    const res = await run()
    ok = true
    return clip ? { ...res, ...clip.result() } : res
  } finally {
    clip?.close({ grantAsyncCredit: ok })
  }
}

export const flushStreamedBrowserClipboardCaptureOnDialog = (id: number): void => {
  const cap = captures.get(id)
  if (cap) {
    cap.dialogOpened = true
    void (cap.text !== undefined && flushToViewer(id, cap, cap.text))
  }
}
