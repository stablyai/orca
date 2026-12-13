import webpush from 'web-push'
import { providerRetryAfter } from '../provider-retry-delay.js'

export type WebPushSubscription = { endpoint: string; p256dhB64: string; authB64: string }

export type WebPushSendInput = {
  subscription: WebPushSubscription
  payload: string
  ttlSeconds: number
  vapid: { publicKey: string; privateKey: string; subject: string }
}

export type WebPushSendResult = { statusCode: number; retryAfterMs?: number }

export type WebPushTransport = (input: WebPushSendInput) => Promise<WebPushSendResult>

type WebPushError = { statusCode?: unknown; headers?: Record<string, string> }

function isWebPushError(error: unknown): error is WebPushError {
  return typeof error === 'object' && error !== null && 'statusCode' in error
}

export function createWebPushFetchTransport(): WebPushTransport {
  return async (input) => {
    try {
      const response = await webpush.sendNotification(
        {
          endpoint: input.subscription.endpoint,
          keys: { p256dh: input.subscription.p256dhB64, auth: input.subscription.authB64 }
        },
        input.payload,
        {
          vapidDetails: {
            subject: input.vapid.subject,
            publicKey: input.vapid.publicKey,
            privateKey: input.vapid.privateKey
          },
          TTL: input.ttlSeconds
        }
      )
      return { statusCode: response.statusCode }
    } catch (error) {
      if (isWebPushError(error) && typeof error.statusCode === 'number') {
        return {
          statusCode: error.statusCode,
          retryAfterMs: providerRetryAfter(error.headers?.['retry-after'])
        }
      }
      throw error
    }
  }
}
