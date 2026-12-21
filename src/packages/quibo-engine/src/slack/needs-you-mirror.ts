import type { HumanGateKind } from '../orca-adapter/types'

export type NeedsYouGateCard = {
  readonly orgId: string
  readonly channelId: string
  readonly gateId: string
  readonly kind: HumanGateKind
  readonly ticketKey: string
  readonly summary: string
}

export type SlackPostMessageResult = {
  readonly ok: boolean
  readonly ts?: string
  readonly error?: string
}

export type NeedsYouMirrorOptions = {
  readonly botToken: string
  readonly apiBaseUrl?: string
  readonly fetchImpl?: typeof fetch
}

export class SlackNeedsYouMirror {
  private readonly botToken: string
  private readonly apiBaseUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(options: NeedsYouMirrorOptions) {
    this.botToken = options.botToken
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://slack.com/api').replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  async postGate(card: NeedsYouGateCard): Promise<SlackPostMessageResult> {
    const response = await this.fetchImpl(`${this.apiBaseUrl}/chat.postMessage`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.botToken}`,
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify({
        channel: card.channelId,
        text: `[Needs you · ${card.kind.toUpperCase()}] ${card.ticketKey}: ${card.summary} (gate: ${card.gateId})`,
        metadata: {
          event_type: 'quibo_needs_you_gate',
          event_payload: {
            orgId: card.orgId,
            gateId: card.gateId,
            kind: card.kind,
            ticketKey: card.ticketKey
          }
        }
      })
    })
    return (await response.json()) as SlackPostMessageResult
  }
}
