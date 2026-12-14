import { z } from 'zod'
import { OpaqueIdSchema } from './wire-scalars.js'

export const PushPlatformSchema = z.enum(['ios', 'android', 'web'])
export const ApnsEnvironmentSchema = z.enum(['sandbox', 'production'])
export const PushNotificationSourceSchema = z.enum([
  'agent-task-complete',
  'terminal-bell',
  'plugin'
])
export const PushAgentStateSchema = z.enum(['needs-input', 'finished'])

// APNs tokens are variable-length byte strings, including longer simulator tokens.
const APNS_TOKEN_PATTERN = /^(?:[0-9a-fA-F]{2})+$/
const FCM_TOKEN_PATTERN = /^[A-Za-z0-9_:.\-]{32,4096}$/
// A web push subscription's P-256 public key (65 bytes) and auth secret (16 bytes), base64url-unpadded.
const WEB_PUSH_P256DH_PATTERN = /^[A-Za-z0-9_-]{80,90}$/
const WEB_PUSH_AUTH_PATTERN = /^[A-Za-z0-9_-]{18,26}$/

// `token` for platform 'web' holds this, JSON-serialized, reusing the same opaque token column
// the other platforms already use rather than adding subscription-specific storage.
export const WebPushSubscriptionSchema = z
  .object({
    endpoint: z.string().url(),
    keys: z
      .object({
        p256dh: z.string().regex(WEB_PUSH_P256DH_PATTERN),
        auth: z.string().regex(WEB_PUSH_AUTH_PATTERN)
      })
      .strict()
  })
  .strict()

export const PushDeviceRegistrationRequestSchema = z
  .object({
    v: z.literal(1),
    deviceId: OpaqueIdSchema,
    platform: PushPlatformSchema,
    token: z.string().min(1).max(4096),
    apnsEnvironment: ApnsEnvironmentSchema.optional()
  })
  .strict()
  .superRefine((value, context) => {
    if (value.platform === 'ios') {
      if (value.apnsEnvironment === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['apnsEnvironment'],
          message: 'apnsEnvironment is required for ios'
        })
      }
      if (!APNS_TOKEN_PATTERN.test(value.token)) {
        context.addIssue({
          code: 'custom',
          path: ['token'],
          message: 'ios token must be hex-encoded bytes'
        })
      }
      return
    }
    if (value.apnsEnvironment !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['apnsEnvironment'],
        message: 'apnsEnvironment is ios only'
      })
    }
    if (value.platform === 'web') {
      const parsed = (() => {
        try {
          return JSON.parse(value.token) as unknown
        } catch {
          return undefined
        }
      })()
      if (!WebPushSubscriptionSchema.safeParse(parsed).success) {
        context.addIssue({
          code: 'custom',
          path: ['token'],
          message: 'web token must be a JSON-encoded push subscription'
        })
      }
      return
    }
    if (!FCM_TOKEN_PATTERN.test(value.token)) {
      context.addIssue({
        code: 'custom',
        path: ['token'],
        message: 'android token must be an FCM registration string'
      })
    }
  })

export const PushDeviceSummarySchema = z
  .object({
    registrationId: OpaqueIdSchema,
    deviceId: OpaqueIdSchema,
    platform: PushPlatformSchema,
    dead: z.boolean()
  })
  .strict()

export type PushPlatform = z.infer<typeof PushPlatformSchema>
export type ApnsEnvironment = z.infer<typeof ApnsEnvironmentSchema>
export type PushNotificationSource = z.infer<typeof PushNotificationSourceSchema>
export type PushAgentState = z.infer<typeof PushAgentStateSchema>
export type PushDeviceRegistrationRequest = z.infer<typeof PushDeviceRegistrationRequestSchema>
export type PushDeviceSummary = z.infer<typeof PushDeviceSummarySchema>
export type WebPushSubscription = z.infer<typeof WebPushSubscriptionSchema>
