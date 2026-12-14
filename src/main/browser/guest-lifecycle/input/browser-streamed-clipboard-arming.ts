import type { IpcMainEvent, WebContents, WebFrameMain } from 'electron'
import {
  isAllowedStreamedClipboardFrameUrl,
  STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL
} from '../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'

// Bounds one-time frame bridge arming ack wait so a stalled subframe cannot stall viewer input.
const STREAMED_BROWSER_CLIPBOARD_ARM_TIMEOUT_MS = 150

const armedGuests = new Map<number, WebContents>()
const knownPreloadFrames = new WeakSet<WebFrameMain>()
const sentClipboardFrames = new WeakSet<WebFrameMain>()
const inFlightArms = new Map<number, Promise<void>>()
const pendingAcks = new Map<number, { guestId: number; frame: WebFrameMain; resolve: () => void }>()
const pendingGuestAcks = new Map<number, Set<number>>()
let isServerPageCheck: ((guestId: number) => boolean) | null = null
let nextAckId = 1

export const setBrowserClipboardServerPageCheck = (
  fn: ((guestId: number) => boolean) | null
): void => {
  isServerPageCheck = fn
}

export const isServerPageForClipboard = (guestId: number): boolean =>
  isServerPageCheck?.(guestId) ?? false

export const isGuestArmedForClipboard = (guestId: number): boolean => armedGuests.has(guestId)

function registerArmAck(guestId: number, frame: WebFrameMain, ackId: number): Promise<void> {
  return new Promise<void>((resolve) => {
    pendingAcks.set(ackId, { guestId, frame, resolve })
    const guestSet = pendingGuestAcks.get(guestId) ?? new Set<number>()
    guestSet.add(ackId)
    pendingGuestAcks.set(guestId, guestSet)
  })
}

function resolveArmAckById(ackId: number): void {
  const entry = pendingAcks.get(ackId)
  if (!entry) {
    return
  }
  pendingAcks.delete(ackId)
  const guestSet = pendingGuestAcks.get(entry.guestId)
  if (guestSet) {
    guestSet.delete(ackId)
    if (guestSet.size === 0) {
      pendingGuestAcks.delete(entry.guestId)
    }
  }
  entry.resolve()
}

function resolveAllGuestArmAcks(guestId: number): void {
  const guestSet = pendingGuestAcks.get(guestId)
  if (!guestSet) {
    return
  }
  for (const ackId of guestSet) {
    resolveArmAckById(ackId)
  }
}

function waitWithTimeout(
  promise: Promise<unknown>,
  timeoutMs: number,
  onTimeout: () => void
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      onTimeout()
      finish()
    }, timeoutMs)
    timer.unref?.()
    void promise.then(finish, finish)
  })
}

export function shouldEnableStreamedBrowserClipboardOnFrameQuery(
  guestId: number,
  frame: WebFrameMain | null
): boolean {
  if (!frame) {
    return false
  }
  try {
    if (frame.isDestroyed()) {
      return false
    }
    knownPreloadFrames.add(frame)
    if (!armedGuests.has(guestId) || !isAllowedStreamedClipboardFrameUrl(frame.url)) {
      sentClipboardFrames.delete(frame)
      return false
    }
    sentClipboardFrames.add(frame)
    return true
  } catch {
    return false
  }
}

export function handleStreamedBrowserClipboardAckIpc(
  event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>,
  ackId: unknown
): void {
  if (typeof ackId !== 'number') {
    return
  }
  const entry = pendingAcks.get(ackId)
  if (!entry || entry.guestId !== event.sender.id || entry.frame !== event.senderFrame) {
    return
  }
  resolveArmAckById(ackId)
}

export function disarmStreamedBrowserClipboardGuest(guestId: number): void {
  const guest = armedGuests.get(guestId)
  armedGuests.delete(guestId)
  resolveAllGuestArmAcks(guestId)
  if (!guest) {
    return
  }
  try {
    if (guest.isDestroyed()) {
      return
    }
    for (const frame of guest.mainFrame.framesInSubtree) {
      try {
        if (!frame.isDestroyed() && sentClipboardFrames.has(frame)) {
          sentClipboardFrames.delete(frame)
          frame.send(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, false)
        }
      } catch {}
    }
  } catch {}
}

export const clearMainFrameClipboardArmOnNavigate = (guest: WebContents): void => {
  if (!armedGuests.has(guest.id)) {
    return
  }
  try {
    const mainFrame = guest.mainFrame
    if (!mainFrame.isDestroyed()) {
      sentClipboardFrames.delete(mainFrame)
    }
  } catch {}
}

export const cleanupStreamedClipboardArmOnDestroy = (guestId: number): void => {
  armedGuests.delete(guestId)
  resolveAllGuestArmAcks(guestId)
  inFlightArms.delete(guestId)
}

/** Arms live eligible frames once before capture-eligible viewer input so unclicked tabs pay zero IPC. */
export async function ensureStreamedBrowserClipboardArmed(
  guest: WebContents,
  watchLifecycle: (guest: WebContents) => void,
  isStillEligible: () => boolean
): Promise<void> {
  const isLive = (): boolean => {
    try {
      return !guest.isDestroyed()
    } catch {
      return false
    }
  }
  if (!isLive() || !isStillEligible()) {
    return
  }
  const id = guest.id
  while (inFlightArms.has(id)) {
    await inFlightArms.get(id)
  }
  if (!isLive() || !isStillEligible()) {
    return
  }
  watchLifecycle(guest)
  armedGuests.set(id, guest)
  let frames: WebFrameMain[]
  try {
    frames = guest.mainFrame.framesInSubtree
  } catch {
    return
  }
  const ackIds: number[] = []
  const waiters: Promise<void>[] = []
  for (const frame of frames) {
    let ackId: number | undefined
    try {
      if (frame.isDestroyed() || sentClipboardFrames.has(frame)) {
        continue
      }
      if (!isAllowedStreamedClipboardFrameUrl(frame.url)) {
        continue
      }
      if (knownPreloadFrames.has(frame)) {
        ackId = nextAckId++
        const waiter = registerArmAck(id, frame, ackId)
        frame.send(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, true, ackId)
        sentClipboardFrames.add(frame)
        ackIds.push(ackId)
        waiters.push(waiter)
      } else {
        frame.send(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, true)
        sentClipboardFrames.add(frame)
      }
    } catch {
      if (ackId !== undefined) {
        resolveArmAckById(ackId)
      }
    }
  }
  if (waiters.length === 0) {
    return
  }
  const armPromise = waitWithTimeout(
    Promise.all(waiters),
    STREAMED_BROWSER_CLIPBOARD_ARM_TIMEOUT_MS,
    () => {
      for (const ackId of ackIds) {
        resolveArmAckById(ackId)
      }
    }
  )
  inFlightArms.set(id, armPromise)
  try {
    await armPromise
  } finally {
    if (inFlightArms.get(id) === armPromise) {
      inFlightArms.delete(id)
    }
  }
}
