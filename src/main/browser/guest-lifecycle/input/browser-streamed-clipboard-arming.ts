import type { IpcMainEvent, WebContents, WebFrameMain } from 'electron'
import {
  isAllowedStreamedClipboardFrameUrl,
  STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL
} from '../../../../shared/browser/guest-lifecycle/browser-streamed-clipboard'

const armedGuests = new Map<number, WebContents>()
const guestsNeedingResweep = new Set<number>()
const sentClipboardFrames = new WeakSet<WebFrameMain>()
let isServerPageCheck: ((guestId: number) => boolean) | null = null
let resolveFrameById: ((processId: number, routingId: number) => WebFrameMain | null) | null = null

// Bounds how long a cold first key waits for the focused frame to install its bridge.
const STREAMED_BROWSER_CLIPBOARD_ACK_TIMEOUT_MS = 500
const pendingAcks = new Map<number, { guestId: number; frame: WebFrameMain; finish: () => void }>()
let nextAckId = 1

function waitForFrameAck(guestId: number, frame: WebFrameMain, ackId: number): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      pendingAcks.delete(ackId)
      resolve()
    }
    const timer = setTimeout(finish, STREAMED_BROWSER_CLIPBOARD_ACK_TIMEOUT_MS)
    timer.unref?.()
    pendingAcks.set(ackId, { guestId, frame, finish })
  })
}

const finishGuestAcks = (guestId: number): void => {
  for (const ack of pendingAcks.values()) {
    if (ack.guestId === guestId) {
      ack.finish()
    }
  }
}

export function handleStreamedBrowserClipboardAck(
  event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>,
  ackId: unknown
): void {
  const ack = typeof ackId === 'number' ? pendingAcks.get(ackId) : undefined
  if (ack && ack.guestId === event.sender.id && ack.frame === event.senderFrame) {
    ack.finish()
  }
}

export const setBrowserClipboardServerPageCheck = (
  fn: ((guestId: number) => boolean) | null
): void => {
  isServerPageCheck = fn
}

export const setBrowserClipboardFrameResolver = (
  fn: ((processId: number, routingId: number) => WebFrameMain | null) | null
): void => {
  resolveFrameById = fn
}

export const isServerPageForClipboard = (guestId: number): boolean =>
  isServerPageCheck?.(guestId) ?? false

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

export function disarmStreamedBrowserClipboardGuest(guestId: number): void {
  const guest = armedGuests.get(guestId)
  armedGuests.delete(guestId)
  guestsNeedingResweep.delete(guestId)
  finishGuestAcks(guestId)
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
  guestsNeedingResweep.add(guest.id)
  try {
    const mainFrame = guest.mainFrame
    if (!mainFrame.isDestroyed()) {
      sentClipboardFrames.delete(mainFrame)
    }
  } catch {}
}

export const cleanupStreamedClipboardArmOnDestroy = (guestId: number): void => {
  armedGuests.delete(guestId)
  guestsNeedingResweep.delete(guestId)
  finishGuestAcks(guestId)
}

/** Arms a single subframe on commit if its load-time query was missed or declined. */
export function armStreamedBrowserClipboardFrame(
  guestId: number,
  processId: number,
  routingId: number
): void {
  if (!armedGuests.has(guestId) || !resolveFrameById) {
    return
  }
  try {
    const frame = resolveFrameById(processId, routingId)
    if (!frame || frame.isDestroyed() || sentClipboardFrames.has(frame)) {
      return
    }
    if (!isAllowedStreamedClipboardFrameUrl(frame.url)) {
      return
    }
    frame.send(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, true)
    sentClipboardFrames.add(frame)
  } catch {}
}

/**
 * Arms live eligible frames once before viewer input, skipping subtree walks once armed.
 * Returns a bounded wait for the focused frame to acknowledge a fresh enable.
 */
export function ensureStreamedBrowserClipboardArmed(
  guest: WebContents,
  watchLifecycle: (guest: WebContents) => void
): Promise<void> | undefined {
  try {
    if (guest.isDestroyed()) {
      return undefined
    }
  } catch {
    return undefined
  }
  const id = guest.id
  if (armedGuests.has(id) && !guestsNeedingResweep.has(id)) {
    return undefined
  }
  let frames: WebFrameMain[]
  let focused: WebFrameMain
  try {
    frames = guest.mainFrame.framesInSubtree
    focused = guest.focusedFrame ?? guest.mainFrame
  } catch {
    return undefined
  }
  watchLifecycle(guest)
  armedGuests.set(id, guest)
  guestsNeedingResweep.delete(id)
  let handled: Promise<void> | undefined
  for (const frame of frames) {
    try {
      if (frame.isDestroyed() || sentClipboardFrames.has(frame)) {
        continue
      }
      if (!isAllowedStreamedClipboardFrameUrl(frame.url)) {
        continue
      }
      if (frame === focused) {
        const ackId = nextAckId++
        frame.send(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, true, ackId)
        handled = waitForFrameAck(id, frame, ackId)
      } else {
        frame.send(STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL, true)
      }
      sentClipboardFrames.add(frame)
    } catch {}
  }
  return handled
}
