import type { IpcMainEvent, WebContents } from 'electron'
import { readStreamedBrowserClipboardText } from '../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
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
type ActiveCapture = {
  guest: WebContents
  deviceId: string | null
  epoch: number
  text?: string
  handled: boolean
  flushed: boolean
}

const activeCaptures = new Map<number, ActiveCapture>()
const credits = new Map<number, { deviceId: string; at: number; epoch: number }>()
const navEpochs = new Map<number, number>()
const viewersByGuest = new Map<number, Set<BrowserClipboardViewer>>()
const watchedGuests = new WeakSet<WebContents>()
let presenceListener: ((id: number, hasViewers: boolean) => void) | null = null

export const setBrowserClipboardViewerPresenceListener = (
  fn: ((id: number, hasViewers: boolean) => void) | null
): void => void (presenceListener = fn)
export const hasBrowserClipboardViewers = (id: number): boolean =>
  (viewersByGuest.get(id)?.size ?? 0) > 0
export const clearStreamedBrowserClipboardCredit = (
  id: number,
  keepDeviceId?: string | null
): void => {
  if (!keepDeviceId || credits.get(id)?.deviceId !== keepDeviceId) {
    credits.delete(id)
  }
}
export function clearStreamedBrowserClipboardCreditOnAgentWithdraw(
  guestIds: Iterable<number | null>
): void {
  if (isBrowserEngineSidecarLaunch()) {
    return
  }
  for (const id of guestIds) {
    if (id !== null) {
      credits.delete(id)
    }
  }
}
export function clearStreamedBrowserClipboardCreditForCaller(
  id: number,
  personRunning: boolean
): void {
  const caller = personRunning ? getActiveRpcCaller() : undefined
  const keep =
    caller?.kind === 'paired-device' && !isAgentRpcCaller(caller) ? caller.deviceId : null
  clearStreamedBrowserClipboardCredit(id, keep)
}
const latestViewer = (id: number, devId: string): BrowserClipboardViewer | null =>
  [...(viewersByGuest.get(id) ?? [])].findLast((v) => v.pairedDeviceId === devId) ?? null

const LOOPBACK_V4 =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/

const isAllowedClipboardFrameUrl = (url: string | undefined): boolean => {
  if (!url) {
    return false
  }
  if (url === 'about:srcdoc' || url === 'about:blank') {
    return true
  }
  const target = url.startsWith('blob:') ? url.slice(5) : url
  try {
    const parsed = new URL(target)
    if (parsed.protocol === 'https:' || (parsed.protocol === 'file:' && !url.startsWith('blob:'))) {
      return true
    }
    if (parsed.protocol !== 'http:') {
      return false
    }
    const h = parsed.hostname
    return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || LOOPBACK_V4.test(h)
  } catch {
    return false
  }
}

export function addBrowserClipboardViewer(id: number, viewer: BrowserClipboardViewer): () => void {
  const viewers = viewersByGuest.get(id) ?? new Set<BrowserClipboardViewer>()
  const had = viewers.size > 0
  viewers.add(viewer)
  viewersByGuest.set(id, viewers)
  if (!had) {
    presenceListener?.(id, true)
  }
  return () => {
    viewers.delete(viewer)
    if (viewers.size === 0 && viewersByGuest.get(id) === viewers) {
      viewersByGuest.delete(id)
      presenceListener?.(id, false)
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
  if (watchedGuests.has(guest)) {
    return
  }
  watchedGuests.add(guest)
  const id = guest.id
  guest.on('did-navigate', () => {
    navEpochs.set(id, (navEpochs.get(id) ?? 0) + 1)
    credits.delete(id)
  })
  // Clears credit on native desktop keyboard input, including inside cross-origin iframes.
  guest.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && !isAgentInjectingInput(guest)) {
      credits.delete(id)
    }
  })
  guest.once('destroyed', () => {
    activeCaptures.delete(id)
    credits.delete(id)
    navEpochs.delete(id)
    viewersByGuest.delete(id)
  })
}

function validCreditViewer(id: number, now: number): BrowserClipboardViewer | null {
  const c = credits.get(id)
  const dt = c ? now - c.at : -1
  const v =
    c &&
    dt >= 0 &&
    dt <= STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS &&
    c.epoch === (navEpochs.get(id) ?? 0)
      ? latestViewer(id, c.deviceId)
      : null
  if (c && !v) {
    credits.delete(id)
  }
  return v
}

export function handleStreamedBrowserClipboardIpc(
  event: IpcMainEvent,
  payload: unknown,
  now: () => number = Date.now
): void {
  const guest = event.sender
  let frameOk = false
  try {
    const f = event.senderFrame
    frameOk = Boolean(f && !f.isDestroyed() && isAllowedClipboardFrameUrl(f.url))
  } catch {}
  const id = guest?.id ?? -1
  const cap = frameOk ? activeCaptures.get(id) : undefined
  const sync = cap?.guest === guest && cap.epoch === (navEpochs.get(id) ?? 0)
  const viewer = frameOk && !sync ? validCreditViewer(id, now()) : null
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'probe' in payload &&
    payload.probe === true
  ) {
    event.returnValue = sync || viewer ? 'armed' : 'unhandled'
    return
  }
  if (!sync && !viewer) {
    event.returnValue = 'unhandled'
    return
  }
  const text = readStreamedBrowserClipboardText({ clipboardText: payload })
  event.returnValue = text === undefined ? 'rejected' : 'captured'
  if (sync) {
    cap.handled = true
    if (text !== undefined) {
      cap.text = text
      cap.flushed = false
    }
    return
  }
  // Single-use credit: one click cannot retry or overwrite the viewer's clipboard a second time.
  credits.delete(id)
  if (text !== undefined) {
    try {
      viewer!.write(text)
    } catch {}
  }
}

export function beginStreamedBrowserClipboardCapture(
  guest: WebContents,
  deviceId: string | null = null,
  now: () => number = Date.now
): StreamedBrowserClipboardCaptureHandle | undefined {
  const id = guest.id
  if (activeCaptures.has(id)) {
    return undefined
  }
  watchGuestLifecycle(guest)
  credits.delete(id)
  const epoch = navEpochs.get(id) ?? 0
  const cap: ActiveCapture = { guest, deviceId, epoch, handled: false, flushed: false }
  activeCaptures.set(id, cap)
  let closed = false
  return {
    result: () => (cap.text !== undefined && !cap.flushed ? { clipboardText: cap.text } : {}),
    close: (options) => {
      if (closed) {
        return
      }
      closed = true
      if (activeCaptures.get(id) === cap) {
        activeCaptures.delete(id)
      }
      const grant =
        options?.grantAsyncCredit !== false &&
        !cap.handled &&
        !cap.flushed &&
        deviceId !== null &&
        (navEpochs.get(id) ?? 0) === epoch &&
        latestViewer(id, deviceId) !== null
      if (grant) {
        credits.set(id, { deviceId, at: now(), epoch })
      } else {
        credits.delete(id)
      }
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
      : caller !== undefined && !isAgentRpcCaller(caller)
        ? true
        : undefined

export const beginActiveViewerClipboardCapture = (
  guest: WebContents,
  capture?: StreamedBrowserClipboardCaptureOption
): StreamedBrowserClipboardCaptureHandle | undefined => {
  if (!capture) {
    return undefined
  }
  const caller = getActiveRpcCaller()
  const deviceId =
    typeof capture === 'string' && isBrowserEngineSidecarLaunch()
      ? capture
      : caller?.kind === 'paired-device' && !isAgentRpcCaller(caller)
        ? caller.deviceId
        : null
  return beginStreamedBrowserClipboardCapture(guest, deviceId)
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

export function flushStreamedBrowserClipboardCaptureOnDialog(id: number): void {
  const cap = activeCaptures.get(id)
  const viewer =
    cap && !cap.flushed && cap.text !== undefined && cap.deviceId
      ? latestViewer(id, cap.deviceId)
      : null
  if (!cap || !viewer || cap.text === undefined) {
    return
  }
  cap.flushed = true
  credits.delete(id)
  try {
    viewer.write(cap.text)
  } catch {}
}
