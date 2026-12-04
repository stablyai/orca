/**
 * What an agent login needs from a browsing tab the password manager watches: the tab, its login
 * tracker, a way to hide the fill picker, and a request/reply channel to the tab's top frame.
 * Replies count only from the tab the request went to, from its top frame, and only once.
 */
import { ipcMain, type WebContents, type WebFrameMain } from 'electron'
import { BROWSER_PASSWORDS_GUEST_CHANNELS } from '../../shared/browser/passwords/browser-passwords-types'
import { readBrowserPasswordToken } from './browser-password-guest-payloads'
import type { BrowserPasswordLoginTracker } from './browser-password-login-tracker'

export type BrowserPasswordAgentGuest = {
  guest: WebContents
  tracker: BrowserPasswordLoginTracker
  /** Hides the fill picker, which would otherwise offer the same login beside the agent's fill. */
  clearFocus: () => void
}

type PendingAgentReply = {
  guestId: number
  resolve: (payload: unknown) => void
  timer: NodeJS.Timeout
}

const agentGuests = new Map<number, BrowserPasswordAgentGuest>()
const pending = new Map<string, PendingAgentReply>()
let replyHandlersInstalled = false

function installReplyHandlers(): void {
  if (replyHandlersInstalled) {
    return
  }
  replyHandlersInstalled = true
  const channels = BROWSER_PASSWORDS_GUEST_CHANNELS
  for (const channel of [
    channels.agentFillResult,
    channels.agentProbeResult,
    channels.agentDocumentResult
  ]) {
    ipcMain.on(channel, (event, payload: unknown) => {
      const handle = agentGuests.get(event.sender.id)
      // Why the top frame only: an iframe on the page must not answer for the page.
      if (handle && event.senderFrame && event.senderFrame === handle.guest.mainFrame) {
        settle(handle.guest.id, payload)
      }
    })
  }
}

function settle(guestId: number, payload: unknown): void {
  const requestId = readBrowserPasswordToken(payload, 'requestId')
  const waiting = requestId ? pending.get(requestId) : undefined
  if (requestId && waiting && waiting.guestId === guestId) {
    pending.delete(requestId)
    clearTimeout(waiting.timer)
    waiting.resolve(payload)
  }
}

/** Called when the password manager starts watching a browsing tab. */
export function registerBrowserPasswordAgentGuest(
  guest: WebContents,
  tracker: BrowserPasswordLoginTracker,
  clearFocus: () => void
): void {
  installReplyHandlers()
  const guestId = guest.id
  agentGuests.set(guestId, { guest, tracker, clearFocus })
  guest.once('destroyed', () => agentGuests.delete(guestId))
}

/** The tab's handle, or null when the password manager does not watch it (no vault, not a tab). */
export function browserPasswordAgentGuest(guestId: number): BrowserPasswordAgentGuest | null {
  const handle = agentGuests.get(guestId)
  return handle && !handle.guest.isDestroyed() ? handle : null
}

/** `null` when no reply comes in time. The payload may hold a password: it goes to `frame` only. */
export function requestBrowserPasswordAgentReply(
  guestId: number,
  frame: WebFrameMain,
  channel: string,
  request: { requestId: string },
  timeoutMs: number
): Promise<unknown> {
  return new Promise((resolve) => {
    pending.set(request.requestId, {
      guestId,
      resolve,
      timer: setTimeout(() => {
        pending.delete(request.requestId)
        resolve(null)
      }, timeoutMs)
    })
    frame.send(channel, request)
  })
}
