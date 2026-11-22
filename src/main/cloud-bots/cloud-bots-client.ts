// The desktop's C1 client (DESIGN 5.1): one route per op, every request and answer read through the
// C1 wire. Bodies and tokens are never logged; the server's words reach the renderer only as
// `message`, cleaned of control characters.
import { CloudBotsErrorBody } from '../../shared/cloud-bots/cloud-bots-errors'
import type {
  CloudBotsFailure,
  CloudBotsOp,
  CloudBotsParams,
  CloudBotsResult,
  CloudBotsValue
} from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { CLOUD_BOTS_ORG_HEADER } from '../../shared/cloud-bots/cloud-bots-wire-primitives'
import {
  DEFAULT_TIMEOUT_MS,
  InvalidParams,
  type Method,
  type Route
} from '../../shared/cloud-bots-ipc/cloud-bots-route-paths'
import { ROUTES } from '../../shared/cloud-bots-ipc/cloud-bots-routes'
import type { BotsIdentity, BotsTokenCache } from './cloud-bots-token-mint'

export { isCloudBotsOp } from '../../shared/cloud-bots-ipc/cloud-bots-routes'

const fail = (error: CloudBotsFailure): { ok: false; error: CloudBotsFailure } => ({
  ok: false,
  error
})
const INVALID = fail({ code: 'invalid_params', status: null })
const UNREACHABLE = (status: number | null) => fail({ code: 'unreachable', status })
const CANCELLED = fail({ code: 'cancelled', status: null })

// Control and bidi characters become spaces so a server message can't reshape where it is shown.
function cleanMessage(text: string): string | undefined {
  return (
    text
      .replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ')
      .trim()
      .slice(0, 500) || undefined
  )
}

function failureFrom(status: number, body: unknown): { ok: false; error: CloudBotsFailure } {
  const parsed = CloudBotsErrorBody.safeParse(body)
  if (!parsed.success) {
    // A connector without the route answers a bare 404: say it isn't there, not that we're offline.
    return status === 404 ? fail({ code: 'not_found', status }) : UNREACHABLE(status)
  }
  const { code, message, retryable, retryAfterMs, reason } = parsed.data.error
  const cleaned = cleanMessage(message)
  return fail({
    code,
    status,
    ...(cleaned ? { message: cleaned } : {}),
    ...(retryable === undefined ? {} : { retryable }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(reason === undefined ? {} : { reason: reason.slice(0, 64) })
  })
}

export type CloudBotsClient = {
  call<K extends CloudBotsOp>(
    op: K,
    params: CloudBotsParams<K>,
    /** Aborts the request; the answer is then `cancelled`. */
    signal?: AbortSignal
  ): Promise<CloudBotsResult<CloudBotsValue<K>>>
}

export function createCloudBotsClient(deps: {
  /** The connector origin, e.g. https://connector.orca.dev. */
  baseUrl: string
  tokens: BotsTokenCache
  /** The current account and team, re-read after each answer: a switch mid-call is signed_out. */
  identity: () => BotsIdentity | null
  fetchImpl?: typeof globalThis.fetch
}): CloudBotsClient {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const sameIdentity = (identity: BotsIdentity): boolean => {
    const now = deps.identity()
    return now?.userId === identity.userId && now.orgId === identity.orgId
  }

  async function send(
    url: URL,
    method: Method,
    token: string,
    orgId: string,
    body: unknown,
    timeoutMs: number,
    cancel: AbortSignal | undefined
  ): Promise<{ status: number; json: unknown } | null> {
    const timeout = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetchImpl(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          [CLOUD_BOTS_ORG_HEADER]: orgId,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect could forward the bearer token to another origin.
        redirect: 'manual',
        signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout
      })
      return { status: response.status, json: await response.json().catch(() => null) }
    } catch {
      return null
    }
  }

  return {
    async call(op, params, signal) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ROUTES is typed per op ({[K in CloudBotsOp]: Route<K>}); TypeScript can't index that mapped type with a generic K.
      const route = ROUTES[op] as Route<typeof op>
      let url: URL
      let body: unknown
      try {
        url = new URL(route.path(params), deps.baseUrl)
        if (route.body) {
          const parsed = route.body.safeParse(
            typeof params === 'object' && params !== null && 'body' in params
              ? params.body
              : undefined
          )
          if (!parsed.success) {
            return INVALID
          }
          body = parsed.data
        }
      } catch (error) {
        if (error instanceof InvalidParams || error instanceof TypeError) {
          return INVALID
        }
        throw error
      }
      const timeoutMs = route.timeoutMs?.(params) ?? DEFAULT_TIMEOUT_MS
      // One fresh token after a 401: the cached one may predate a sign-out elsewhere or a role change.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (signal?.aborted) {
          return CANCELLED
        }
        const token = await deps.tokens.get()
        if (!token.ok) {
          return fail(token.error)
        }
        const answer = await send(
          url,
          route.method,
          token.token,
          token.identity.orgId,
          body,
          timeoutMs,
          signal
        )
        if (signal?.aborted) {
          return CANCELLED
        }
        if (!sameIdentity(token.identity)) {
          return fail({ code: 'signed_out', status: 401 })
        }
        if (!answer) {
          return UNREACHABLE(null)
        }
        if (answer.status === 401 && attempt === 0) {
          deps.tokens.invalidate(token.token)
          continue
        }
        if (answer.status < 200 || answer.status >= 300) {
          return failureFrom(answer.status, answer.json)
        }
        const parsed = route.response.safeParse(answer.json)
        return parsed.success ? { ok: true, value: parsed.data } : UNREACHABLE(answer.status)
      }
      return fail({ code: 'unauthenticated', status: 401 })
    }
  }
}
