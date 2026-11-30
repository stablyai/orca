import { createHash, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  DELIVERY_RECEIPT_VERSION,
  type DeliveryReceiptPayload,
  type DeliverySender
} from './delivery-receipt-contract'

/** A newer Orca may name sender kinds this one does not, so a verified kind is an open string. */
export type VerifiedDeliveryReceipt = Omit<DeliveryReceiptPayload, 'sender'> & {
  sender: Omit<DeliverySender, 'kind'> & { kind: string }
}

export type DeliveryReceiptVerdict =
  | { signed: true; receipt: VerifiedDeliveryReceipt }
  | {
      signed: false
      reason:
        | 'missing'
        | 'malformed'
        | 'bad-signature'
        | 'other-key'
        | 'other-text'
        | 'other-recipient'
        | 'expired'
        | 'replayed'
    }

const fileSchema = lazyZodSchema(() =>
  z.object({ payload: z.string().min(1), signature: z.string().min(1) })
)

const senderSchema = lazyZodSchema(() =>
  z.object({
    kind: z.string(),
    name: z.string().nullable(),
    id: z.string().nullable(),
    chatId: z.string().nullable(),
    host: z.string().nullable()
  })
)

const payloadSchema = lazyZodSchema(() =>
  z.object({
    v: z.literal(DELIVERY_RECEIPT_VERSION),
    messageId: z.string().min(1),
    sentAt: z.number(),
    deliveredAt: z.number(),
    expiresAt: z.number(),
    sender: senderSchema,
    recipientChatId: z.string().min(1),
    messageType: z.string(),
    textSha256: z.string().regex(/^[0-9a-f]{64}$/),
    keyId: z.string().min(1)
  })
)

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * What a hook does with a receipt, as a reference: anything short of every check passing is
 * unsigned, and what an unsigned message may do is the hook's own setting, never Orca's.
 * `accept` records a message id and returns false when it was already accepted (single use).
 */
export function verifyDeliveryReceipt(input: {
  receipt: string | null
  publicKeyPem: string
  prompt: string
  recipientChatId: string
  now: number
  accept: (messageId: string, expiresAt: number) => boolean
}): DeliveryReceiptVerdict {
  if (input.receipt === null) {
    return { signed: false, reason: 'missing' }
  }
  const file = fileSchema.safeParse(parseJson(input.receipt))
  if (!file.success) {
    return { signed: false, reason: 'malformed' }
  }
  const bytes = Buffer.from(file.data.payload, 'base64url')
  let valid = false
  let publicKeyId: string
  try {
    const publicKey = createPublicKey(input.publicKeyPem)
    const der = publicKey.export({ type: 'spki', format: 'der' })
    publicKeyId = createHash('sha256').update(der).digest('hex').slice(0, 16)
    valid = verify(null, bytes, publicKey, Buffer.from(file.data.signature, 'base64url'))
  } catch {
    return { signed: false, reason: 'bad-signature' }
  }
  if (!valid) {
    return { signed: false, reason: 'bad-signature' }
  }
  const payload = payloadSchema.safeParse(parseJson(bytes.toString('utf8')))
  if (!payload.success) {
    return { signed: false, reason: 'malformed' }
  }
  const receipt = payload.data
  if (receipt.keyId !== publicKeyId) {
    return { signed: false, reason: 'other-key' }
  }
  if (receipt.textSha256 !== createHash('sha256').update(input.prompt, 'utf8').digest('hex')) {
    return { signed: false, reason: 'other-text' }
  }
  if (receipt.recipientChatId !== input.recipientChatId) {
    return { signed: false, reason: 'other-recipient' }
  }
  if (input.now >= receipt.expiresAt || input.now < receipt.deliveredAt - 60_000) {
    return { signed: false, reason: 'expired' }
  }
  if (!input.accept(receipt.messageId, receipt.expiresAt)) {
    return { signed: false, reason: 'replayed' }
  }
  return { signed: true, receipt }
}
