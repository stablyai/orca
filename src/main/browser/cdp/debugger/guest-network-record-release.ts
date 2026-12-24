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

  constructor(private readonly send: SendCommand) {}

  noteCommand(
    method: string,
    params: Record<string, unknown>,
    sent: Promise<unknown>,
    sessionId = ''
  ): void {
    if (!method.startsWith('Network.') || STATELESS_NETWORK_COMMAND.test(method)) {
      return
    }
    const session = this.sessions.get(sessionId)
    if (method === 'Network.disable') {
      this.sessions.delete(sessionId)
    } else if (session && method !== 'Network.enable') {
      session.pinned = true
    } else {
      // Only accepted commands: a refused enable must not be replayed, nor a made-up session kept.
      const accepted =
        method === 'Network.enable' ? { enableParams: params } : { pinned: true as const }
      void sent.then(
        () =>
          this.sessions.set(sessionId, {
            enableParams: {},
            requests: 0,
            pinned: false,
            ...this.sessions.get(sessionId),
            ...accepted
          }),
        () => {}
      )
    }
  }

  noteEvent(method: string, params: Record<string, unknown> | undefined, sessionId = ''): void {
    if (method === 'Target.detachedFromTarget' && typeof params?.sessionId === 'string') {
      this.sessions.delete(params.sessionId)
      return
    }
    if (method !== 'Network.requestWillBeSent') {
      return
    }
    const session = this.sessions.get(sessionId)
    if (!session || session.pinned || ++session.requests < MAX_RETAINED_NETWORK_REQUESTS) {
      return
    }
    session.requests = 0
    // Unawaited to keep the gap short: a request ending inside it sends the client no completion event.
    const target = sessionId || undefined
    void this.send('Network.disable', {}, target).catch(() => {})
    void this.send('Network.enable', session.enableParams, target).catch(() => {})
  }

  clear(): void {
    this.sessions.clear()
  }
}
