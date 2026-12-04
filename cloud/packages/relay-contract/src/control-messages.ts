import { z } from 'zod'
import {
  Base6432ByteSchema,
  Base64Raw24ByteSchema,
  Base64Url32ByteSchema,
  EpochMsSchema,
  GenerationSchema,
  OpaqueIdSchema,
  PositiveDurationMsSchema,
  RelayHostIdSchema
} from './wire-scalars.js'

const AppVersionSchema = z.string().min(1).max(128)
const BoundedCiphertextSchema = z
  .string()
  .min(1)
  .max(16 * 1024)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
const ConnectionKindSchema = z.enum(['invite', 'resume'])

export const HostHelloSchema = z
  .object({
    v: z.literal(1),
    relayHostId: RelayHostIdSchema,
    assignmentEpoch: GenerationSchema,
    hostPublicKeyB64: Base6432ByteSchema,
    appVersion: AppVersionSchema,
    previousGeneration: GenerationSchema.optional(),
    controlResumeSecret: Base64Url32ByteSchema.optional()
  })
  .strict()

export const HostChallengeSchema = z
  .object({
    challengeId: OpaqueIdSchema,
    relayEphemeralPublicKeyB64: Base6432ByteSchema,
    nonceB64: Base64Raw24ByteSchema,
    ciphertextB64: BoundedCiphertextSchema,
    expiresAt: EpochMsSchema
  })
  .strict()

export const HostChallengeAckSchema = z
  .object({ challengeId: OpaqueIdSchema, proofB64: Base6432ByteSchema })
  .strict()

// Advertise via upgrade header: strict deployed HostHelloSchema rejects new hello keys.
export const RELAY_HOST_CAPABILITIES_HEADER = 'x-orca-host-capabilities'
// Echo director assignment lease on upgrade; older cells ignore unknown headers, current cells shadow-check.
export const RELAY_ASSIGNMENT_LEASE_HEADER = 'x-orca-relay-assignment-lease'
// Advertise before sending pendingConns details: legacy strict parsers would reject the entire ack.
export const RELAY_HOST_CAPABILITY_PENDING_CONN_DETAILS = 'pending-conn-details'
export const RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME = 'idle-regional-rehome-v1'
// The host can send the keepalive below. A relay that supports it says so with a keepalive-offer
// after the hello-ack; only then does the host send it. Relays that never offer keep pinging.
export const RELAY_HOST_CAPABILITY_CLIENT_KEEPALIVE = 'client-keepalive-v1'
// Host accepts an optional e2eeHello on conn-open and can attach with early auth/e2ee_ready headers.
export const RELAY_HOST_CAPABILITY_EARLY_E2EE_HELLO = 'early-e2ee-hello-v1'
// Fast-connect WebSocket upgrade headers (strictly additive; older peers ignore them and use frame auth).
// Phone auth uses standard Authorization Bearer so mobile HTTP clients strip it on cross-origin redirects.
export const RELAY_PHONE_AUTH_HEADER = 'authorization'
export const RELAY_PHONE_E2EE_HELLO_HEADER = 'x-orca-e2ee-hello'
export const RELAY_HOST_DATA_TICKET_HEADER = 'x-orca-host-data-ticket'
export const RELAY_HOST_DATA_GENERATION_HEADER = 'x-orca-host-data-generation'
export const RELAY_HOST_DATA_E2EE_READY_HEADER = 'x-orca-e2ee-ready'
export const RELAY_HOST_DATA_ATTACHED_HEADER = 'x-orca-data-attached'
export const RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER = 'x-orca-e2ee-ready-forwarded'
export const MAX_EARLY_E2EE_HEADER_BYTES = 4096

const EARLY_E2EE_HEADER_B64URL_RE = /^[A-Za-z0-9_-]+$/
const EARLY_E2EE_TEXT_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
const RELAY_PHONE_BEARER_RE = /^Bearer\s+(\S+)$/i

export function decodeRelayPhoneAuthHeader(header: string | null | undefined): string | null {
  if (!header) {
    return null
  }
  const match = RELAY_PHONE_BEARER_RE.exec(header.trim())
  return match?.[1] ?? null
}

export function decodeEarlyE2eeHeader(
  header: string | null | undefined,
  maxBytes = MAX_EARLY_E2EE_HEADER_BYTES
): string | null {
  if (!header || header.length > Math.ceil((maxBytes * 4) / 3) + 4) {
    return null
  }
  if (!EARLY_E2EE_HEADER_B64URL_RE.test(header)) {
    return null
  }
  try {
    const padded = header.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(padded)
    if (binary.length === 0 || binary.length > maxBytes) {
      return null
    }
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return EARLY_E2EE_TEXT_DECODER.decode(bytes)
  } catch {
    return null
  }
}
// Exact frames: the edge answers the request without waking the host's object, so they never vary.
export const RELAY_CLIENT_KEEPALIVE_FRAME = '{"type":"keepalive"}'
export const RELAY_CLIENT_KEEPALIVE_ACK_FRAME = '{"type":"keepalive-ack"}'

export const KeepaliveOfferSchema = z
  .object({
    type: z.literal('keepalive-offer'),
    v: z.literal(1),
    intervalMs: z.number().int().min(1_000).max(60_000)
  })
  .strict()

export function parseRelayHostCapabilities(
  header: string | string[] | undefined
): ReadonlySet<string> {
  const raw = Array.isArray(header) ? header.join(',') : (header ?? '')
  return new Set(
    raw
      .split(',')
      .map((token) => token.trim())
      .filter((token) => token.length > 0 && token.length <= 64)
      .slice(0, 16)
  )
}

// Optional details support older cells; emit only to hosts advertising support.
const PendingConnectionSchema = z
  .object({
    connId: OpaqueIdSchema,
    connTicket: Base64Url32ByteSchema,
    kind: ConnectionKindSchema.optional(),
    relayDeviceId: OpaqueIdSchema.optional()
  })
  .strict()

export const HostHelloAckSchema = z
  .object({
    v: z.literal(1),
    generation: GenerationSchema,
    controlResumeSecret: Base64Url32ByteSchema,
    leaseExpiresAt: EpochMsSchema,
    activeConnIds: z.array(OpaqueIdSchema).max(8),
    pendingConns: z.array(PendingConnectionSchema).max(8)
  })
  .strict()

export const ConnectionOpenSchema = z
  .object({
    connId: OpaqueIdSchema,
    connTicket: Base64Url32ByteSchema,
    kind: ConnectionKindSchema,
    relayDeviceId: OpaqueIdSchema,
    attachDeadlineMs: PositiveDurationMsSchema,
    e2eeHello: z.string().min(1).max(MAX_EARLY_E2EE_HEADER_BYTES).optional()
  })
  .strict()

export const HostDataAuthSchema = z
  .object({
    v: z.literal(1),
    connTicket: Base64Url32ByteSchema,
    generation: GenerationSchema
  })
  .strict()

export const InviteCreateSchema = z
  .object({ reqId: OpaqueIdSchema, relayDeviceId: OpaqueIdSchema })
  .strict()

export const InviteCreatedSchema = z
  .object({
    reqId: OpaqueIdSchema,
    inviteToken: Base64Url32ByteSchema,
    expiresAt: EpochMsSchema,
    maxAttempts: z.number().int().positive().max(16)
  })
  .strict()

export const DeviceRevokeSchema = z
  .object({ reqId: OpaqueIdSchema, relayDeviceId: OpaqueIdSchema })
  .strict()

export const AuthRefreshSchema = z
  .object({
    relayJwt: z
      .string()
      .min(1)
      .max(8 * 1024)
  })
  .strict()

export const DrainSchema = z
  .object({
    graceMs: z
      .number()
      .int()
      .nonnegative()
      .max(60 * 60 * 1000),
    recovery: z.literal('resolve-director')
  })
  .strict()

export const HeartbeatSchema = z.object({ t: EpochMsSchema }).strict()

export type HostHello = z.infer<typeof HostHelloSchema>
export type HostChallenge = z.infer<typeof HostChallengeSchema>
export type HostChallengeAck = z.infer<typeof HostChallengeAckSchema>
export type HostHelloAck = z.infer<typeof HostHelloAckSchema>
export type ConnectionOpen = z.infer<typeof ConnectionOpenSchema>
export type HostDataAuth = z.infer<typeof HostDataAuthSchema>
export type InviteCreate = z.infer<typeof InviteCreateSchema>
export type InviteCreated = z.infer<typeof InviteCreatedSchema>
export type DeviceRevoke = z.infer<typeof DeviceRevokeSchema>
export type AuthRefresh = z.infer<typeof AuthRefreshSchema>
export type Drain = z.infer<typeof DrainSchema>
export type Heartbeat = z.infer<typeof HeartbeatSchema>
