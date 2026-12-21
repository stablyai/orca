export type SlackWebSocketLike = {
  readonly readyState: number
  send(data: string): void
  close(): void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: string }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: unknown) => void) | null
}

export type SlackSocketEnvelope = {
  readonly envelope_id: string
  readonly type: string
  readonly payload?: Record<string, unknown>
}

export type SlackSocketClientOptions = {
  readonly appToken: string
  readonly apiBaseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly createWebSocket: (url: string) => SlackWebSocketLike
  readonly onEnvelope: (envelope: SlackSocketEnvelope) => Promise<void> | void
}

/**
 * Outbound Slack Socket Mode WebSocket client for quibo-engine.
 * Calls apps.connections.open with SLACK_APP_TOKEN and acknowledges every envelope immediately.
 */
export class SlackSocketModeClient {
  private readonly appToken: string
  private readonly apiBaseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly createWebSocket: (url: string) => SlackWebSocketLike
  private readonly onEnvelope: (envelope: SlackSocketEnvelope) => Promise<void> | void
  private socket: SlackWebSocketLike | null = null

  constructor(options: SlackSocketClientOptions) {
    this.appToken = options.appToken
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://slack.com/api').replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.createWebSocket = options.createWebSocket
    this.onEnvelope = options.onEnvelope
  }

  async connect(): Promise<void> {
    const response = await this.fetchImpl(`${this.apiBaseUrl}/apps.connections.open`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.appToken}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    })
    const body = (await response.json()) as { ok?: boolean; url?: string; error?: string }
    if (!body.ok || !body.url) {
      throw new Error(`Slack apps.connections.open failed: ${body.error ?? 'missing url'}`)
    }

    const ws = this.createWebSocket(body.url)
    this.socket = ws
    ws.onmessage = (event: { data: string }) => {
      const parsed = JSON.parse(event.data) as SlackSocketEnvelope
      if (parsed.envelope_id) {
        ws.send(JSON.stringify({ envelope_id: parsed.envelope_id }))
      }
      void this.onEnvelope(parsed)
    }
  }

  disconnect(): void {
    this.socket?.close()
    this.socket = null
  }
}
