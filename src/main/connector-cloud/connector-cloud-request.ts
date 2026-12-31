import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { z } from 'zod'
import { ConnectorErrorResponse } from '#shared/connectors/connector-cloud-contract'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { chromiumNetError } from '../network/chromium-net-error'

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000

// A refusal may carry words for the owner, e.g. why `host_key_limit` refused this machine; control
// and bidi characters become spaces so they can't reshape where it is shown.
const ConnectorRefusal = lazyZodSchema(() =>
  ConnectorErrorResponse.extend({
    reason: z.string().max(64).optional().catch(undefined),
    message: z
      .string()
      .max(500)
      .transform((text) => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim() || undefined)
      .optional()
      .catch(undefined)
  })
)

export type ConnectorFailure = {
  ok: false
  /** null when no readable HTTP answer arrived: network loss, timeout, or a body that is not the contract. */
  status: number | null
  /** The cloud's error code, when it sent one. */
  error: string | null
  retryAfterMs: number | null
  /** The cloud's words for the owner, when it sent some. */
  message?: string
  /** The cloud's tag for its refusal, e.g. `features` on a hello_required for a feature change. */
  reason?: string
  /** The connector-token route still refused this sign-in after the shared session refresh. */
  sessionRefused?: true
  /** Why a fetch got no answer: its net::ERR, TLS, DNS or socket code, or the name of a timeout or abort. */
  cause?: string
}
/** An answer that is not the contract reads like no answer at all. */
export const UNREADABLE_ANSWER: ConnectorFailure = {
  ok: false,
  status: null,
  error: null,
  retryAfterMs: null
}

// The auth service's refusals of this computer's sign-in: pinned to another machine, not a
// desktop's, or holding a host key the cloud doesn't know for this install (a fresh sign-in resets it).
const SIGN_IN_STOPS: ReadonlySet<string> = new Set([
  'machine_mismatch',
  'desktop_session_required',
  'host_key_mismatch',
  'recent_sign_in_required'
])

/** A refusal no retry can fix, e.g. `client_too_old`; any other failure is retried after a backoff. */
export function connectorStop(failure: ConnectorFailure): string | null {
  if (failure.status === 426) {
    return 'client_too_old'
  }
  // The cloud requires a host-key proof this host could not make (its key file is unreadable).
  if (failure.status === 403 && failure.error === 'host_proof_required') {
    return 'host_proof_required'
  }
  return failure.status === 403 && failure.error && SIGN_IN_STOPS.has(failure.error)
    ? failure.error
    : null
}

/** Whether only signing in to Orca again on this computer lifts the stop. */
export function connectorStopNeedsSignIn(stop: string | null): boolean {
  return stop !== null && SIGN_IN_STOPS.has(stop)
}

/** No account to call as: signed out, switched away, or Orca quitting. */
export const SIGNED_OUT: ConnectorFailure = {
  ok: false,
  status: 401,
  error: 'signed_out',
  retryAfterMs: null
}

export type ConnectorResult<T> = { ok: true; value: T } | ConnectorFailure

export type ConnectorRequest = {
  fetchImpl: typeof globalThis.fetch
  url: string
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  /** Omitted for a GET or DELETE. */
  body?: unknown
  token?: string
  /** Sent beside the content type and token. */
  headers?: Record<string, string>
  timeoutMs?: number
  signal?: AbortSignal
}

function failure(
  status: number | null,
  error: string | null = null,
  retryAfterMs: number | null = null,
  message?: string,
  reason?: string
): ConnectorFailure {
  return {
    ok: false,
    status,
    error,
    retryAfterMs,
    ...(message ? { message } : {}),
    ...(reason ? { reason } : {})
  }
}

/** The longest Retry-After honoured; past it a timer could overflow and fire at once, in a loop. */
export const CONNECTOR_MAX_RETRY_AFTER_MS = 10 * 60_000

// Chromium names the reason in the message, Node under `cause`; a timeout or abort only has its name. Any other error is no failed fetch.
function fetchFailureCode(error: unknown): string | null {
  const netError = chromiumNetError(error)
  if (netError) {
    return netError
  }
  const cause = error instanceof Error ? error.cause : null
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
  if (typeof code === 'string') {
    return code
  }
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    ? error.name
    : null
}

/** No answer, with the reason when `error` is a failed fetch. */
export function unreachedAnswer(error: unknown): ConnectorFailure {
  const cause = fetchFailureCode(error)
  return cause === null ? UNREADABLE_ANSWER : { ...UNREADABLE_ANSWER, cause }
}

function readRetryAfterMs(response: Response): number | null {
  const value = response.headers.get('retry-after')?.trim()
  if (!value) {
    return null
  }
  // Retry-After is delay-seconds or an HTTP-date (RFC 9110 §10.2.3).
  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1000
    return ms > 0 ? Math.min(ms, CONNECTOR_MAX_RETRY_AFTER_MS) : null
  }
  const at = Date.parse(value)
  // Date.parse normalizes impossible dates (31 Feb becomes 3 Mar); only an exact
  // IMF-fixdate round-trip is a real HTTP-date.
  if (new Date(at).toUTCString() !== value) {
    return null
  }
  const ms = at - Date.now()
  return ms > 0 ? Math.min(ms, CONNECTOR_MAX_RETRY_AFTER_MS) : null
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    await cancelUnreadResponseBody(response)
    return undefined
  }
}

export async function requestConnector<TSchema extends z.ZodType>(
  request: ConnectorRequest,
  schema: TSchema
): Promise<ConnectorResult<z.infer<TSchema>>> {
  const timeout = AbortSignal.timeout(request.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS)
  let response: Response
  try {
    response = await request.fetchImpl(request.url, {
      method: request.method ?? 'POST',
      headers: {
        ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(request.token ? { authorization: `Bearer ${request.token}` } : {}),
        ...request.headers
      },
      // A redirect would replay the token to whatever origin it named.
      redirect: 'error',
      signal: request.signal ? AbortSignal.any([timeout, request.signal]) : timeout,
      body: request.body === undefined ? undefined : JSON.stringify(request.body)
    })
  } catch (error) {
    return unreachedAnswer(error)
  }
  if (!response.ok) {
    const error = ConnectorRefusal.safeParse(await readJson(response))
    return failure(
      response.status,
      error.success ? error.data.error : null,
      readRetryAfterMs(response),
      error.success ? error.data.message : undefined,
      error.success ? error.data.reason : undefined
    )
  }
  // Only the contract's success counts: 204 with no body for a no-content reader, else its JSON (a
  // 202 Accepted carries one too).
  const payload = response.status === 204 ? undefined : await readJson(response)
  if (response.status !== 204 && payload === undefined) {
    return failure(null)
  }
  const parsed = schema.safeParse(payload)
  return parsed.success ? { ok: true, value: parsed.data } : failure(null)
}
