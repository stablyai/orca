import { createHmac, randomBytes } from 'node:crypto'
import {
  isValidWebhookSecretFormat,
  WEBHOOK_SECRET_PREFIX
} from '#shared/outbound-webhooks/outbound-webhook-secret'
import { OutboundWebhookError } from '#shared/outbound-webhooks/outbound-webhook-types'

export function generateWebhookSecret(): string {
  return `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString('base64')}`
}

export function decodeWebhookSecret(secret: string): Buffer {
  if (!isValidWebhookSecretFormat(secret)) {
    throw new OutboundWebhookError(
      'invalid_argument',
      'Invalid webhook secret: must use canonical whsec_<base64> format decoding to 24-64 bytes'
    )
  }
  return Buffer.from(secret.slice(WEBHOOK_SECRET_PREFIX.length), 'base64')
}

export type SignedWebhookHeaders = {
  'Content-Type': 'application/json'
  'webhook-id': string
  'webhook-timestamp': string
  'webhook-signature': string
}

/** Standard Webhooks HMAC-SHA256 headers over `${id}.${timestamp}.${rawBody}`. */
export function signWebhookPayload(args: {
  secret: string
  eventId: string
  timestampSec: number
  rawBody: string
}): SignedWebhookHeaders {
  const key = decodeWebhookSecret(args.secret)
  const timestamp = String(Math.floor(args.timestampSec))
  const signature = createHmac('sha256', key)
    .update(`${args.eventId}.${timestamp}.${args.rawBody}`)
    .digest('base64')
  return {
    'Content-Type': 'application/json',
    'webhook-id': args.eventId,
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${signature}`
  }
}
