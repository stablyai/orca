import { PUSH_DEFAULTS } from '@topo-cloud/push-contract/push-limits'
import { z } from 'zod'

export const PUSH_DATABASE_POOL_MAX = 10

const OptionalTextSchema = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional()
)

const EnvSchema = z.object({
  TOPO_PUSH_MODE: z.enum(['active', 'validation']).default('active'),
  PORT: z.coerce.number().int().positive().default(8080),
  TOPO_PUSH_PUBLIC_URL: z.string().url(),
  TOPO_PUSH_DATABASE_URL: OptionalTextSchema,
  // Turso (libSQL) takes priority over TOPO_PUSH_DATABASE_URL when set.
  TOPO_PUSH_TURSO_URL: OptionalTextSchema,
  TOPO_PUSH_TURSO_AUTH_TOKEN: OptionalTextSchema,
  TOPO_PUSH_DATA_DIR: z.string().min(1).default('./data/push'),
  TOPO_PUSH_DATABASE_POOL_MAX: z.coerce.number().int().positive().max(100).optional(),
  TOPO_PUSH_APNS_KEY: OptionalTextSchema,
  TOPO_PUSH_APNS_KEY_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[A-Z0-9]{10}$/)
      .optional()
  ),
  TOPO_PUSH_APPLE_TEAM_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[A-Z0-9]{10}$/)
      .optional()
  ),
  TOPO_PUSH_APNS_TOPIC: z.string().min(1).max(255).default(PUSH_DEFAULTS.apnsTopic),
  // Android/FCM is out of scope for now; keep optional so iOS+Web can run without it.
  TOPO_PUSH_FCM_PROJECT_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[a-z0-9-]{4,64}$/)
      .optional()
  ),
  TOPO_PUSH_VAPID_PUBLIC_KEY: OptionalTextSchema,
  TOPO_PUSH_VAPID_PRIVATE_KEY: OptionalTextSchema,
  TOPO_PUSH_VAPID_SUBJECT: OptionalTextSchema,
  // How many proxies append to x-forwarded-for after the client. 0 is Cloud Run
  // alone; raise it to 1 when a load balancer fronts the service.
  TOPO_PUSH_TRUSTED_PROXY_HOPS: z.coerce.number().int().nonnegative().max(8).default(0)
})

export type ApnsCredentials = { keyPem: string; keyId: string; teamId: string }

export type VapidCredentials = { publicKey: string; privateKey: string; subject: string }

export type PushConfig = {
  mode: 'active' | 'validation'
  port: number
  publicUrl: string
  databaseUrl?: string
  tursoUrl?: string
  tursoAuthToken?: string
  dataDir: string
  databasePoolMax: number
  apns?: ApnsCredentials
  apnsTopic: string
  fcmProjectId?: string
  webPush?: VapidCredentials
  trustedProxyHops: number
}

function canonicalOrigin(value: string, name: string): string {
  const url = new URL(value)
  if (url.origin !== value || url.pathname !== '/') throw new Error(`${name} must be an origin`)
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new Error(`${name} must use HTTPS outside loopback development`)
  }
  return value
}

// The APNs key, key id, and team id are one credential; a partial set would
// pass startup and then fail every iOS send at runtime.
function readApnsCredentials(parsed: z.infer<typeof EnvSchema>): ApnsCredentials | undefined {
  const parts = [
    parsed.TOPO_PUSH_APNS_KEY,
    parsed.TOPO_PUSH_APNS_KEY_ID,
    parsed.TOPO_PUSH_APPLE_TEAM_ID
  ]
  const present = parts.filter((value) => value !== undefined).length
  if (present === 0) return undefined
  if (present !== parts.length) {
    throw new Error('APNs key, key id, and team id must be configured together')
  }
  const keyPem = parsed.TOPO_PUSH_APNS_KEY!
  if (!keyPem.includes('-----BEGIN')) throw new Error('TOPO_PUSH_APNS_KEY must be PEM text')
  return {
    keyPem,
    keyId: parsed.TOPO_PUSH_APNS_KEY_ID!,
    teamId: parsed.TOPO_PUSH_APPLE_TEAM_ID!
  }
}

// The VAPID public key, private key, and subject are one credential; a partial
// set would pass startup and then fail every web push send at runtime.
function readVapidCredentials(parsed: z.infer<typeof EnvSchema>): VapidCredentials | undefined {
  const parts = [
    parsed.TOPO_PUSH_VAPID_PUBLIC_KEY,
    parsed.TOPO_PUSH_VAPID_PRIVATE_KEY,
    parsed.TOPO_PUSH_VAPID_SUBJECT
  ]
  const present = parts.filter((value) => value !== undefined).length
  if (present === 0) return undefined
  if (present !== parts.length) {
    throw new Error('VAPID public key, private key, and subject must be configured together')
  }
  return {
    publicKey: parsed.TOPO_PUSH_VAPID_PUBLIC_KEY!,
    privateKey: parsed.TOPO_PUSH_VAPID_PRIVATE_KEY!,
    subject: parsed.TOPO_PUSH_VAPID_SUBJECT!
  }
}

export function loadPushConfig(env: NodeJS.ProcessEnv = process.env): PushConfig {
  const parsed = EnvSchema.parse(
    Object.fromEntries(
      Object.entries(env).map(([key, value]) => [
        key,
        key !== 'TOPO_PUSH_MODE' && value?.trim() === '' ? undefined : value
      ])
    )
  )
  return {
    mode: parsed.TOPO_PUSH_MODE,
    port: parsed.PORT,
    publicUrl: canonicalOrigin(parsed.TOPO_PUSH_PUBLIC_URL, 'TOPO_PUSH_PUBLIC_URL'),
    databaseUrl: parsed.TOPO_PUSH_DATABASE_URL,
    tursoUrl: parsed.TOPO_PUSH_TURSO_URL,
    tursoAuthToken: parsed.TOPO_PUSH_TURSO_AUTH_TOKEN,
    dataDir: parsed.TOPO_PUSH_DATA_DIR,
    databasePoolMax: parsed.TOPO_PUSH_DATABASE_POOL_MAX ?? PUSH_DATABASE_POOL_MAX,
    apns: readApnsCredentials(parsed),
    apnsTopic: parsed.TOPO_PUSH_APNS_TOPIC,
    fcmProjectId: parsed.TOPO_PUSH_FCM_PROJECT_ID,
    webPush: readVapidCredentials(parsed),
    trustedProxyHops: parsed.TOPO_PUSH_TRUSTED_PROXY_HOPS
  }
}
