import { z } from 'zod'
import { ApnsEnvironmentSchema, PushPlatformSchema } from './device-registration-messages.js'
import { EpochMsSchema, OpaqueIdSchema, PushHostFingerprintSchema } from './wire-scalars.js'

// Private calls between the push gateway and the push edge, authorized by a shared bearer.
export const EdgeDeviceSchema = z
  .object({
    registrationId: OpaqueIdSchema,
    platform: PushPlatformSchema,
    token: z.string().min(1).max(4096),
    apnsEnvironment: ApnsEnvironmentSchema.optional(),
    // The provider has already refused this token, so the host must be told.
    dead: z.boolean(),
    // The gateway row's updated_at: an older copy never replaces a newer one.
    version: EpochMsSchema
  })
  .strict()

export const EdgeHostOfferSchema = z
  .object({
    hostFingerprint: PushHostFingerprintSchema,
    // All of the host's phones, as the gateway's database had them at `readAt`.
    devices: z.array(EdgeDeviceSchema).max(64),
    readAt: EpochMsSchema
  })
  .strict()
export const EdgeHostAnswerSchema = z.object({ accepted: z.boolean() })

export const EdgeDeviceDeleteSchema = z
  .object({ hostFingerprint: PushHostFingerprintSchema, registrationId: OpaqueIdSchema })
  .strict()

export const EdgeReceiptQuerySchema = z
  .object({
    receiptId: z.uuid(),
    recipient: z.string().regex(/^[0-9a-f]{64}$/),
    silent: z.boolean()
  })
  .strict()
export const EdgeReceiptAnswerSchema = z.object({ covered: z.boolean() })

// What a shard counted since its last report. The gateway ignores a name it does not know.
export const EdgeCountersSchema = z.record(z.string().max(40), z.number().int().nonnegative())

// Names a provider that has just refused the token it was given.
export const EdgeProviderTokensRequestSchema = z
  .object({ rejected: z.enum(['apns', 'fcm']).optional() })
  .strict()
export const EdgeProviderTokensSchema = z.object({
  // Null when this gateway has no Apple key.
  apns: z.object({ token: z.string().min(1), issuedAt: EpochMsSchema }).nullable(),
  // Null while Google will not issue one, which must not hold back the Apple token.
  fcm: z.object({ token: z.string().min(1), expiresAt: EpochMsSchema }).nullable()
})

export type EdgeDevice = z.infer<typeof EdgeDeviceSchema>
export type EdgeHostOffer = z.infer<typeof EdgeHostOfferSchema>
export type EdgeReceiptQuery = z.infer<typeof EdgeReceiptQuerySchema>
export type EdgeCounters = z.infer<typeof EdgeCountersSchema>
export type EdgeProviderTokensRequest = z.infer<typeof EdgeProviderTokensRequestSchema>
export type EdgeProviderTokens = z.infer<typeof EdgeProviderTokensSchema>
