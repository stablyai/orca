import { mainSessionFetch } from '../../../network/main-session-fetch'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { E2EEKeypair } from '../../rpc/server/pairing/e2ee-keypair'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { parseRetryAfterHeaderMs } from '../../../../shared/network/retry-after-header'
import {
  RelayAssignAbortedError,
  RelayAssignRateLimitedError,
  relayAssignRateKey,
  sharedRelayAssignRateGate,
  type RelayAssignRateGate
} from './relay-assign-rate-gate'
import type { RelayRegion } from '../region-selection/relay-region-probe'
import {
  RelayRegionCorrectionResponseSchema,
  type RelayRegionCorrectionRequest
} from '../region-selection/relay-region-correction-protocol'

const RELAY_HTTP_REQUEST_DEADLINE_MS = 15_000
const RELAY_RETRY_AFTER_MAX_MS = 5 * 60_000

const RelayTokenResponseSchema = lazyZodSchema(() =>
  z
    .object({
      relayToken: z
        .string()
        .min(1)
        .max(8 * 1024),
      expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
    })
    .strict()
)

const AssignmentResponseSchema = lazyZodSchema(() =>
  z
    .object({
      v: z.literal(1),
      cellUrl: z.string().min(1).max(2048),
      assignmentEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      lease: z
        .string()
        .min(1)
        .max(8 * 1024),
      regionCorrection: RelayRegionCorrectionResponseSchema.optional().catch(undefined),
      // Validated per entry in relayAlternateCellUrls so a bad entry never rejects the assignment.
      alternateCellUrls: z.unknown().optional(),
      // Validated in relayAuthOrigin so a bad value never rejects the assignment.
      authOrigin: z.unknown().optional()
    })
    .strict()
)

// Mirror relay-contract RELAY_HOST_CAPABILITY_ORIGIN_ALTERNATES and
// RELAY_HOST_CAPABILITY_FRONT_DOOR_AUTH. A header, not a body key, so an older director ignores it;
// a director sends alternateCellUrls / authOrigin only when it sees the matching capability.
export const RELAY_ASSIGN_CAPABILITY_HEADERS = {
  'x-orca-host-capabilities': 'origin-alternates-v1, front-door-auth-v1'
} as const

// Mirror relay-contract AssignmentResponse.alternateCellUrls: at most two origins.
const RELAY_MAX_ALTERNATE_CELL_URLS = 2

export type RelayAuthorization = z.infer<typeof RelayTokenResponseSchema>
export type RelayAssignment = Omit<
  z.infer<typeof AssignmentResponseSchema>,
  'alternateCellUrls' | 'authOrigin'
> & {
  // Other origins reaching the same host session as cellUrl, in preference order; never cellUrl.
  // RelayControlOrigin resumes the control on these when the cellUrl path stalls (desktop only).
  alternateCellUrls?: string[]
  // A second origin for relay token renewal (the front door this assignment routes through), which
  // serves /v1/desktop/auth/refresh and /v1/desktop/auth/relay-token. Only ever cellUrl or one of
  // alternateCellUrls, so credentials go nowhere the relay JWT does not already go.
  authOrigin?: string
}

export class RelayHttpError extends Error {
  constructor(
    readonly operation: 'token-exchange' | 'assignment',
    readonly statusCode: number,
    readonly retryAfterMs: number | null = null
  ) {
    super(`relay_${operation}_failed_${statusCode}`)
  }
}

// Distinguish local pacing from director 429s so one refusal does not look like many.
export class RelayAssignLocallyPacedError extends RelayHttpError {
  constructor(retryAfterMs: number) {
    super('assignment', 429, retryAfterMs)
    this.message = 'relay_assignment_locally_paced_429'
  }
}

function relayRetryAfterMs(value: string | null): number | null {
  return parseRetryAfterHeaderMs(value, RELAY_RETRY_AFTER_MAX_MS)
}

export function shouldRetryRelayConnectionError(error: unknown): boolean {
  if (error instanceof RelayAssignAbortedError) {
    return false
  }
  if (!(error instanceof RelayHttpError)) {
    return true
  }
  return (
    error.statusCode >= 500 ||
    error.statusCode === 408 ||
    error.statusCode === 425 ||
    error.statusCode === 429
  )
}

export function deriveRelayHostId(publicKey: Uint8Array): string {
  return createHash('sha256').update(publicKey).digest('base64url').slice(0, 16)
}

function isAllowedRelayOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    const loopback =
      url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
    return (
      url.origin === value && (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    )
  } catch {
    return false
  }
}

function isCanonicalHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch {
    return false
  }
}

// Drop entries that are invalid, duplicate, or equal to cellUrl instead of failing the answer.
function relayAlternateCellUrls(value: unknown, cellUrl: string): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const kept: string[] = []
  for (const entry of value.slice(0, RELAY_MAX_ALTERNATE_CELL_URLS)) {
    if (
      typeof entry === 'string' &&
      entry.length <= 2048 &&
      entry !== cellUrl &&
      !kept.includes(entry) &&
      isCanonicalHttpsOrigin(entry)
    ) {
      kept.push(entry)
    }
  }
  return kept.length > 0 ? kept : undefined
}

// Keep authOrigin only when it is a canonical https origin this assignment already connects to.
function relayAuthOrigin(
  value: unknown,
  cellUrl: string,
  alternateCellUrls: string[] | undefined
): string | undefined {
  if (typeof value !== 'string' || !isCanonicalHttpsOrigin(value)) {
    return undefined
  }
  return value === cellUrl || alternateCellUrls?.includes(value) ? value : undefined
}

export async function exchangeRelayAuthorization(input: {
  endpoint: string
  accessToken: string
  keypair: E2EEKeypair
  fetch?: typeof globalThis.fetch
  requestDeadlineMs?: number
}): Promise<RelayAuthorization> {
  const relayHostId = deriveRelayHostId(input.keypair.publicKey)
  const response = await (input.fetch ?? mainSessionFetch)(input.endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${input.accessToken}`,
      'content-type': 'application/json'
    },
    signal: AbortSignal.timeout(input.requestDeadlineMs ?? RELAY_HTTP_REQUEST_DEADLINE_MS),
    body: JSON.stringify({ relayHostId, hostPublicKeyB64: input.keypair.publicKeyB64 })
  })
  if (!response.ok) {
    const retryAfterMs = relayRetryAfterMs(response.headers.get('retry-after'))
    await cancelUnreadResponseBody(response)
    throw new RelayHttpError('token-exchange', response.status, retryAfterMs)
  }
  const parsed = RelayTokenResponseSchema.safeParse(await response.json())
  if (!parsed.success) {
    throw new RelayHttpError('token-exchange', 502)
  }
  return parsed.data
}

type RelayAssignmentRequest = {
  directorUrl: string
  relayToken: string
  relayHostId: string
  reconnect?: boolean
  preferredRegion?: RelayRegion
  regionCorrection?: RelayRegionCorrectionRequest
  fetch?: typeof globalThis.fetch
  requestDeadlineMs?: number
  isCurrent?: () => boolean
  assignRateGate?: RelayAssignRateGate
  // The front door the host was last handed (its assignment's authOrigin or cellUrl): asked once
  // when the director never answers, as where the director's hostname is unreachable (China).
  fallbackOrigin?: string
}

export async function requestRelayAssignment(
  input: RelayAssignmentRequest
): Promise<RelayAssignment> {
  if (!isAllowedRelayOrigin(input.directorUrl)) {
    throw new RelayHttpError('assignment', 400)
  }
  const gate = input.assignRateGate ?? sharedRelayAssignRateGate
  const rateKey = relayAssignRateKey(input.directorUrl, input.relayHostId)
  try {
    await gate.reserve(rateKey, input.isCurrent)
  } catch (error) {
    if (error instanceof RelayAssignRateLimitedError) {
      // Expose over-budget Retry-After as paced 429 so schedulers retry without parking pairing IPC.
      throw new RelayAssignLocallyPacedError(error.retryAfterMs)
    }
    throw error
  }
  return await sendRelayAssignment(input, (retryAfterMs) =>
    gate.noteRetryAfter(rateKey, retryAfterMs)
  )
}

// Compatibility field retries are one logical attempt/slot; rebooking would add 5s per fallback.
async function sendRelayAssignment(
  input: RelayAssignmentRequest,
  noteRetryAfter: (retryAfterMs: number) => void
): Promise<RelayAssignment> {
  // Superseded callers cannot assign after booking or between compatibility retries.
  if (input.isCurrent && !input.isCurrent()) {
    throw new RelayAssignAbortedError()
  }
  let response: Response
  try {
    response = await postRelayAssignment(input)
  } catch (error) {
    const fallback = input.fallbackOrigin
    if (!fallback || fallback === input.directorUrl || !isCanonicalHttpsOrigin(fallback)) {
      throw error
    }
    if (input.isCurrent && !input.isCurrent()) {
      throw new RelayAssignAbortedError()
    }
    // Only an assignment naming the front door itself is used, so a fallback answer can never
    // send this host, or its token renewal, anywhere it did not just ask. A pause the front door
    // asks for (429/503 Retry-After) is surfaced and paces the gate; any other refusal keeps the
    // director's error and paces nothing.
    let assignment: RelayAssignment
    try {
      assignment = await sendRelayAssignment(
        { ...input, directorUrl: fallback, fallbackOrigin: undefined },
        () => {}
      )
    } catch (fallbackError) {
      if (fallbackError instanceof RelayAssignAbortedError) {
        throw fallbackError
      }
      if (
        fallbackError instanceof RelayHttpError &&
        fallbackError.retryAfterMs !== null &&
        [429, 503].includes(fallbackError.statusCode)
      ) {
        noteRetryAfter(fallbackError.retryAfterMs)
        throw fallbackError
      }
      throw error
    }
    const { cellUrl, authOrigin, alternateCellUrls } = assignment
    if (cellUrl !== fallback || (authOrigin ?? fallback) !== fallback || alternateCellUrls) {
      throw error
    }
    return assignment
  }
  if (!response.ok) {
    const retryAfterMs = relayRetryAfterMs(response.headers.get('retry-after'))
    if (retryAfterMs !== null) {
      noteRetryAfter(retryAfterMs)
    }
    await cancelUnreadResponseBody(response)
    if (input.regionCorrection && response.status === 400) {
      return await sendRelayAssignment({ ...input, regionCorrection: undefined }, noteRetryAfter)
    }
    if (input.preferredRegion && response.status === 400) {
      return await sendRelayAssignment({ ...input, preferredRegion: undefined }, noteRetryAfter)
    }
    if (input.reconnect && response.status === 400) {
      return await sendRelayAssignment({ ...input, reconnect: false }, noteRetryAfter)
    }
    throw new RelayHttpError('assignment', response.status, retryAfterMs)
  }
  const parsed = AssignmentResponseSchema.safeParse(await response.json())
  if (!parsed.success || !isAllowedRelayOrigin(parsed.data.cellUrl)) {
    throw new RelayHttpError('assignment', 502)
  }
  const {
    alternateCellUrls: rawAlternateCellUrls,
    authOrigin: rawAuthOrigin,
    ...assignment
  } = parsed.data
  const alternateCellUrls = relayAlternateCellUrls(rawAlternateCellUrls, assignment.cellUrl)
  const authOrigin = relayAuthOrigin(rawAuthOrigin, assignment.cellUrl, alternateCellUrls)
  return {
    ...assignment,
    ...(alternateCellUrls ? { alternateCellUrls } : {}),
    ...(authOrigin ? { authOrigin } : {})
  }
}

function postRelayAssignment(input: RelayAssignmentRequest): Promise<Response> {
  return (input.fetch ?? mainSessionFetch)(`${input.directorUrl}/v1/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${input.relayToken}`,
      'content-type': 'application/json',
      ...RELAY_ASSIGN_CAPABILITY_HEADERS
    },
    signal: AbortSignal.timeout(input.requestDeadlineMs ?? RELAY_HTTP_REQUEST_DEADLINE_MS),
    body: JSON.stringify({
      v: 1,
      relayHostId: input.relayHostId,
      ...(input.regionCorrection ? { regionCorrection: input.regionCorrection } : {}),
      ...(input.preferredRegion ? { preferredRegion: input.preferredRegion } : {}),
      ...(input.reconnect ? { reconnect: true } : {})
    })
  })
}
