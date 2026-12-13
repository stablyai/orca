import type { IpcMainInvokeEvent, WebContents } from 'electron'
import {
  isAllowedStreamedClipboardFrameUrl,
  readStreamedBrowserClipboardText
} from '../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'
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
  dialogOpened: boolean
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
export const clearStreamedBrowserClipboardCredit = (id: number, keepId?: string | null): void => {
  if (!keepId || credits.get(id)?.deviceId !== keepId) {
    credits.delete(id)
  }
}
export const clearStreamedBrowserClipboardCreditOnAgentWithdraw = (
  guestIds: Iterable<number | null>
): void => {
  if (!isBrowserEngineSidecarLaunch()) {
    for (const id of guestIds) {
      if (id !== null) {
        credits.delete(id)
      }
    }
  }
}
export const clearStreamedBrowserClipboardCreditForCaller = (
  id: number,
  personRunning: boolean
): void => {
  const c = personRunning ? getActiveRpcCaller() : undefined
  clearStreamedBrowserClipboardCredit(
    id,
    c?.kind === 'paired-device' && !isAgentRpcCaller(c) ? c.deviceId : null
  )
}
const latestViewer = (id: number, devId: string): BrowserClipboardViewer | null =>
  [...(viewersByGuest.get(id) ?? [])].findLast((v) => v.pairedDeviceId === devId) ?? null
const deliverToViewer = (viewer: BrowserClipboardViewer, text: string): void => {
  try {
    viewer.write(text)
  } catch {}
}
const activeViewerFor = (id: number, cap: ActiveCapture): BrowserClipboardViewer | null =>
  cap.deviceId ? latestViewer(id, cap.deviceId) : null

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
  event: IpcMainInvokeEvent,
  payload: unknown,
  now: () => number = Date.now
): 'armed' | 'captured' | 'rejected' | 'unhandled' {
  const guest = event.sender
  let frameOk = false
  try {
    const f = event.senderFrame
    frameOk = Boolean(f && !f.isDestroyed() && isAllowedStreamedClipboardFrameUrl(f.url))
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
    return sync || viewer ? 'armed' : 'unhandled'
  }
  if (!sync && !viewer) {
    return 'unhandled'
  }
  const text = readStreamedBrowserClipboardText({ clipboardText: payload })
  if (sync) {
    cap.handled = true
    if (text !== undefined) {
      const dialogViewer = cap.dialogOpened ? activeViewerFor(id, cap) : null
      if (dialogViewer) {
        cap.flushed = true
        credits.delete(id)
        deliverToViewer(dialogViewer, text)
      } else {
        cap.text = text
        cap.flushed = false
      }
    }
    return text === undefined ? 'rejected' : 'captured'
  }
  // Single-use credit: one click cannot retry or overwrite the viewer's clipboard a second time.
  credits.delete(id)
  if (text !== undefined) {
    deliverToViewer(viewer!, text)
  }
  return text === undefined ? 'rejected' : 'captured'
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
  const cap: ActiveCapture = {
    guest,
    deviceId,
    epoch,
    handled: false,
    flushed: false,
    dialogOpened: false
  }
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
  if (!cap) {
    return
  }
  cap.dialogOpened = true
  const viewer = !cap.flushed && cap.text !== undefined ? activeViewerFor(id, cap) : null
  if (!viewer || cap.text === undefined) {
    return
  }
  cap.flushed = true
  credits.delete(id)
  deliverToViewer(viewer, cap.text)
}
