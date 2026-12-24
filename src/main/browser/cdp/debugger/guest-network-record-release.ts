import type { WebContents } from 'electron'
import { sendGuestCdpCommand } from './guest-cdp-command'

/** About 3.5 KB each: Chromium keeps one record per request until the page navigates or Network is disabled. */
export const MAX_RETAINED_NETWORK_REQUESTS = 20_000

type NetworkSession = { enableParams: Record<string, unknown>; requests: number; pinned: boolean }
type SendCommand = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string
) => Promise<unknown>

// Everything else on the domain may set state (headers, throttling, cache) that Network.disable resets.
const STATELESS_NETWORK_COMMAND =
  /^Network\.(get\w+|searchInResponseBody|loadNetworkResource|(clear|delete|set)\w*Cookies?|clearBrowserCache|replayXHR)$/

/** Buffer limits only evict bodies, so a long-lived polling page grows its renderer without bound. */
export class GuestNetworkRecordRelease {
  private readonly sessions = new Map<string, NetworkSession>()
  private readonly unanswered = new Map<string, Set<Promise<unknown>>>()

  constructor(private readonly send: SendCommand) {}

  /** Nothing is released while a command on the session is unanswered. */
  noteCommand(
    method: string,
    params: Record<string, unknown>,
    sent: Promise<unknown>,
    sessionId = ''
  ): void {
    const unanswered = this.unanswered.get(sessionId) ?? new Set()
    this.unanswered.set(sessionId, unanswered.add(sent))
    const settle = (accepted: boolean): void => {
      unanswered.delete(sent)
      // Replaced or gone once the session detached.
      if (this.unanswered.get(sessionId) !== unanswered) {
        return
      }
      if (unanswered.size === 0) {
        this.unanswered.delete(sessionId)
      }
      if (!STATELESS_NETWORK_COMMAND.test(method)) {
        this.applyCommand(method, params, accepted, sessionId)
      }
    }
    void sent.then(
      () => settle(true),
      () => settle(false)
    )
  }

  private applyCommand(
    method: string,
    params: Record<string, unknown>,
    accepted: boolean,
    sessionId: string
  ): void {
    const session = this.sessions.get(sessionId)
    const enabling = method === 'Network.enable'
    if (enabling || method === 'Network.disable') {
      if (!accepted) {
        return
      }
      if (!enabling) {
        // A pin outlives disable: replies can arrive out of order, so it may be the newer of the two.
        if (!session?.pinned) {
          this.sessions.delete(sessionId)
        }
        return
      }
    }
    // Pinned even when refused: revoked remote access rejects a setting Chromium already applied.
    this.sessions.set(sessionId, {
      enableParams: enabling ? params : (session?.enableParams ?? {}),
      requests: session?.requests ?? 0,
      pinned: !enabling || (session?.pinned ?? false)
    })
  }

  noteEvent(method: string, params: Record<string, unknown> | undefined, sessionId = ''): void {
    if (method === 'Target.detachedFromTarget' && typeof params?.sessionId === 'string') {
      this.sessions.delete(params.sessionId)
      this.unanswered.delete(params.sessionId)
      return
    }
    const session = this.sessions.get(sessionId)
    if (!session) {
      return
    }
    if (method === 'Page.frameNavigated' && isMainFrame(params?.frame)) {
      session.requests = 0
      return
    }
    if (
      method !== 'Network.requestWillBeSent' ||
      ++session.requests < MAX_RETAINED_NETWORK_REQUESTS ||
      session.pinned ||
      this.unanswered.has(sessionId)
    ) {
      return
    }
    session.requests = 0
    // Unawaited to keep the gap short: a request ending inside it sends the client no completion event.
    const target = sessionId || undefined
    void this.send('Network.disable', {}, target).catch(() => {})
    void this.send('Network.enable', session.enableParams, target).catch(() => {})
  }
}

function isMainFrame(frame: unknown): boolean {
  return typeof frame === 'object' && frame !== null && !('parentId' in frame && frame.parentId)
}

// Per native attachment, not per proxy: a screencast can keep the debugger attached across proxies.
const attachments = new WeakMap<WebContents, GuestNetworkRecordRelease>()

/** Tracks one command an agent sent, on the debugger attachment it was sent through. */
export function noteGuestNetworkCommand(
  guest: WebContents,
  method: string,
  params: Record<string, unknown>,
  sent: Promise<unknown>,
  sessionId?: string
): void {
  if (!method.startsWith('Network.') || guest.isDestroyed() || !guest.debugger.isAttached()) {
    return
  }
  const records = attachments.get(guest) ?? trackAttachment(guest)
  records.noteCommand(method, params, sent, sessionId)
}

function trackAttachment(guest: WebContents): GuestNetworkRecordRelease {
  const dbg = guest.debugger
  const records = new GuestNetworkRecordRelease((method, params, sessionId) =>
    sendGuestCdpCommand(guest, method, params, sessionId, { fromDebugger: true })
  )
  const onMessage = (
    _event: unknown,
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): void => records.noteEvent(method, params, sessionId)
  attachments.set(guest, records)
  dbg.on('message', onMessage)
  dbg.once('detach', () => {
    attachments.delete(guest)
    dbg.removeListener('message', onMessage)
  })
  return records
}
