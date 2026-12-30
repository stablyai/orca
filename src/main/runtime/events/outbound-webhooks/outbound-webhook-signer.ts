import { createHmac, randomBytes } from 'node:crypto'

const SECRET_PREFIX = 'whsec_'

export function generateWebhookSecret(): string {
  return `${SECRET_PREFIX}${randomBytes(32).toString('base64')}`
}

export function decodeWebhookSecret(secret: string): Buffer {
  if (!secret.startsWith(SECRET_PREFIX)) {
    throw new Error('Invalid webhook secret format: expected whsec_<base64>')
  }
  const encoded = secret.slice(SECRET_PREFIX.length)
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length < 24 || bytes.length > 64 || bytes.toString('base64') !== encoded) {
    throw new Error('Invalid webhook secret: must decode to 24-64 bytes of standard base64')
  }
  return bytes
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
