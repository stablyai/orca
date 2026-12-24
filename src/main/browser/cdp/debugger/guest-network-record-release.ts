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
  private unanswered = 0

  constructor(private readonly send: SendCommand) {}

  /** State changes only when Chromium accepts a command; nothing is released while one is unanswered. */
  noteCommand(
    method: string,
    params: Record<string, unknown>,
    sent: Promise<unknown>,
    sessionId = ''
  ): void {
    if (STATELESS_NETWORK_COMMAND.test(method)) {
      return
    }
    this.unanswered++
    void sent.then(
      () => {
        this.unanswered--
        if (method === 'Network.disable') {
          this.sessions.delete(sessionId)
          return
        }
        const session = this.sessions.get(sessionId)
        const enabling = method === 'Network.enable'
        this.sessions.set(sessionId, {
          enableParams: enabling ? params : (session?.enableParams ?? {}),
          requests: session?.requests ?? 0,
          pinned: !enabling || (session?.pinned ?? false)
        })
      },
      () => {
        this.unanswered--
      }
    )
  }

  noteEvent(method: string, params: Record<string, unknown> | undefined, sessionId = ''): void {
    if (method === 'Target.detachedFromTarget' && typeof params?.sessionId === 'string') {
      this.sessions.delete(params.sessionId)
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
      this.unanswered > 0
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
