import type { PushDelivery } from '../../delivery/push-delivery-message.js'
import type { PushProviderOutcome } from '../push-provider-outcome.js'
import type { WebPushTransport } from './web-push-transport.js'

export type WebPushDevice = { endpoint: string; p256dh: string; auth: string }

export type WebPushCredentials = { publicKey: string; privateKey: string; subject: string }

export type WebPushClientOptions = {
  credentials: WebPushCredentials
  transport: WebPushTransport
  now?: () => number
}

type WebPushSendResult = Awaited<ReturnType<WebPushTransport>>

// The browser's own service worker renders this; keep it small, well under the
// push service's per-message size budget once AEAD-encrypted.
export function webPushPayload(delivery: PushDelivery): string {
  return JSON.stringify({
    title: delivery.title,
    body: delivery.body,
    tag: delivery.collapseId,
    silent: delivery.sound === false,
    topo: delivery.topo
  })
}

export class WebPushClient {
  constructor(private readonly options: WebPushClientOptions) {}

  async send(delivery: PushDelivery, device: WebPushDevice): Promise<PushProviderOutcome> {
    const now = (this.options.now ?? Date.now)()
    if (delivery.expiresAt <= now) return { status: 'error', reason: 'expired' }
    let result: WebPushSendResult
    try {
      result = await this.options.transport({
        subscription: {
          endpoint: device.endpoint,
          p256dhB64: device.p256dh,
          authB64: device.auth
        },
        payload: webPushPayload(delivery),
        ttlSeconds: Math.max(0, Math.ceil((delivery.expiresAt - now) / 1000)),
        vapid: this.options.credentials
      })
    } catch (error) {
      return {
        status: 'error',
        reason: error instanceof Error ? error.name : 'transport_failed',
        retryable: true
      }
    }
    const { statusCode, retryAfterMs } = result
    if (statusCode >= 200 && statusCode < 300) return { status: 'sent' }
    // The push service retired this subscription (unsubscribed, expired, or endpoint gone).
    if (statusCode === 404 || statusCode === 410) {
      return { status: 'dead', reason: `http_${statusCode}` }
    }
    return {
      status: 'error',
      reason: `http_${statusCode}`,
      retryable: statusCode === 429 || statusCode >= 500,
      retryAfterMs: Math.max(statusCode === 429 ? 60_000 : 10_000, retryAfterMs ?? 0)
    }
  }
}
