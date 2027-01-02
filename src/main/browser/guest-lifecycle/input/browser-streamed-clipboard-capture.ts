import type { IpcMainInvokeEvent, WebContents } from 'electron'
import {
  isAllowedStreamedClipboardFrameUrl,
  readStreamedBrowserClipboardText
} from '#shared/browser/guest-lifecycle/browser-streamed-clipboard'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
import {
  armStreamedBrowserClipboardFrame,
  cleanupStreamedClipboardArmOnDestroy,
  clearMainFrameClipboardArmOnNavigate,
  disarmStreamedBrowserClipboardGuest
} from './browser-streamed-clipboard-arming'

// Matches Chromium's 5 s transient activation window for async copy handlers and ClipboardItem blobs.
const STREAMED_BROWSER_CLIPBOARD_CREDIT_WINDOW_MS = 4_500
type BrowserClipboardViewer = { pairedDeviceId: string; write: (text: string) => void }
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
let nextToken = 1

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

export const clearStreamedBrowserClipboardCredit = (id: number, keepId?: string | null): void => {
  if (!keepId || credits.get(id)?.deviceId !== keepId) {
    credits.delete(id)
  }
}

export const clearStreamedBrowserClipboardCredits = (guestIds: Iterable<number | null>): void => {
  for (const id of guestIds) {
    if (id !== null) {
      credits.delete(id)
    }
  }
}

export function addBrowserClipboardViewer(id: number, viewer: BrowserClipboardViewer): () => void {
  const set = viewers.get(id) ?? new Set<BrowserClipboardViewer>()
  viewers.set(id, set.add(viewer))
  return () => {
    set.delete(viewer)
    if (set.size === 0 && viewers.get(id) === set) {
      viewers.delete(id)
      disarmStreamedBrowserClipboardGuest(id)
    }
    if (
      credits.get(id)?.deviceId === viewer.pairedDeviceId &&
      !latestViewer(id, viewer.pairedDeviceId)
    ) {
      credits.delete(id)
    }
  }
}

export function watchStreamedClipboardGuestLifecycle(guest: WebContents): void {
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
    clearMainFrameClipboardArmOnNavigate(guest)
  })
  guest.on(
    'did-frame-navigate',
    (_e, _url, _code, _status, isMainFrame, processId: number, routingId: number) => {
      if (!isMainFrame) {
        armStreamedBrowserClipboardFrame(id, processId, routingId)
      }
    }
  )
  // Native desktop input aborts active capture and clears credit, including in OOPIFs.
  guest.on('before-input-event', (_e, i) => i.type === 'keyDown' && onNative())
  guest.on(
    'before-mouse-event',
    (_e, m) => (m.type === 'mouseDown' || m.type === 'mouseUp') && onNative()
  )
  guest.once('destroyed', () => {
    cleanupStreamedClipboardArmOnDestroy(id)
    ;[captures, credits, epochs, viewers].forEach((m) => m.delete(id))
  })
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

type ClipboardIpcReply = number | 'captured' | 'rejected' | 'unhandled'

/** A page either asks for the token of the copy it may make, or sends the copied text. */
type ClipboardMessage =
  | { kind: 'probe' }
  | { kind: 'copy'; token: number | undefined; text: string | undefined }

function readClipboardMessage(payload: unknown): ClipboardMessage {
  const fields = typeof payload === 'object' && payload !== null ? payload : {}
  if ('probe' in fields && fields.probe === true) {
    return { kind: 'probe' }
  }
  return {
    kind: 'copy',
    token: 'token' in fields && typeof fields.token === 'number' ? fields.token : undefined,
    text: readStreamedBrowserClipboardText({
      clipboardText: 'text' in fields ? fields.text : payload
    })
  }
}

function isFromAllowedFrame(event: IpcMainInvokeEvent): boolean {
  try {
    const frame = event.senderFrame
    return Boolean(frame && !frame.isDestroyed() && isAllowedStreamedClipboardFrameUrl(frame.url))
  } catch {
    return false
  }
}

export function handleStreamedBrowserClipboardIpc(
  event: IpcMainInvokeEvent,
  payload: unknown,
  now: () => number = Date.now
): ClipboardIpcReply {
  const guest = event.sender
  const id = guest.id
  if (!isFromAllowedFrame(event)) {
    return 'unhandled'
  }
  const capture = captures.get(id)
  if (capture?.guest === guest && capture.epoch === (epochs.get(id) ?? 0)) {
    return answerDuringCapture(id, capture, readClipboardMessage(payload))
  }
  const match = validCredit(id, now())
  return match ? answerWithCredit(id, match, readClipboardMessage(payload)) : 'unhandled'
}

/** The input that may copy is still running: keep the text for its result. */
function answerDuringCapture(
  id: number,
  capture: Cap,
  message: ClipboardMessage
): ClipboardIpcReply {
  if (capture.flushed) {
    return 'unhandled'
  }
  if (message.kind === 'probe') {
    return capture.token
  }
  if (message.token !== undefined && message.token !== capture.token) {
    return 'unhandled'
  }
  capture.handled = true
  if (message.text === undefined) {
    return 'rejected'
  }
  // A dialog holds the input open, so its result would come too late.
  const sent = capture.dialogOpened && flushToViewer(id, capture, message.text)
  if (!sent) {
    capture.text = message.text
  }
  return 'captured'
}

/** The input has ended, but the page may still finish one copy it started. */
function answerWithCredit(
  id: number,
  { credit, viewer }: NonNullable<ReturnType<typeof validCredit>>,
  message: ClipboardMessage
): ClipboardIpcReply {
  if (message.kind === 'probe') {
    return credit.token
  }
  if (message.token !== undefined && message.token !== credit.token) {
    return 'unhandled'
  }
  // Single-use credit: one click cannot retry or overwrite the viewer's clipboard a second time.
  credits.delete(id)
  if (message.text === undefined) {
    return 'rejected'
  }
  try {
    viewer.write(message.text)
  } catch {
    // A viewer that just left must not fail the page's copy.
  }
  return 'captured'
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
  watchStreamedClipboardGuestLifecycle(guest)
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

export const flushStreamedBrowserClipboardCaptureOnDialog = (id: number): void => {
  const cap = captures.get(id)
  if (cap) {
    cap.dialogOpened = true
    void (cap.text !== undefined && flushToViewer(id, cap, cap.text))
  }
}
