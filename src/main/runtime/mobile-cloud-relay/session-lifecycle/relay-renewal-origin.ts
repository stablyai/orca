import { isBackgroundRefreshSuspended } from '../../../power/system-power-lifecycle'
import { cloudSessionFetch } from '../../../network/main-session-fetch'
import { OrcaCloudRequestError } from '../../../orca-profiles/cloud-auth/profile-cloud-client'
import {
  exchangeRelayAuthorization,
  RelayHttpError,
  type RelayAuthorization
} from '../director/relay-http-client'
import type { RelayHostCloseReason } from '#shared/remote-runtime/relay/relay-host-close-reason'
import { StaleRelayBrokerError } from './relay-session-broker-contract'
import type {
  RelayAccessTokenRefresh,
  RelaySessionBrokerOptions
} from './relay-session-broker-contract'

// The relay-token endpoint on a director-provided authOrigin (AssignmentResponse.authOrigin).
// Session refresh never moves: the refresh token and its answers stay on the configured auth base.
export function relayTokenEndpointAt(authOrigin: string): string {
  return new URL('/v1/desktop/auth/relay-token', `${authOrigin}/`).toString()
}

// The relay-token request got no usable answer from its origin: no response at all, or a 5xx.
export class RelayTokenUnansweredError extends Error {
  constructor(cause: unknown) {
    super('relay_token_unanswered', { cause })
  }
}

// Which origin the next relay-token exchange uses. Without an authOrigin every attempt uses the
// configured endpoint, exactly as before authOrigin existed. With one, each unanswered exchange
// flips to the other origin; any other failure (an answer, a local error) returns to the auth base.
export class RelayRenewalOrigin {
  private viaAuthOrigin = false

  // undefined: the configured relay-token endpoint.
  next(authOrigin: string | undefined): string | undefined {
    return this.viaAuthOrigin && authOrigin ? authOrigin : undefined
  }

  succeeded(): void {
    this.viaAuthOrigin = false
  }

  failed(error: unknown, authOrigin: string | undefined): void {
    this.viaAuthOrigin =
      authOrigin !== undefined && error instanceof RelayTokenUnansweredError && !this.viaAuthOrigin
  }
}

/** The relay-token exchange, tried once more if a 401 for the access token yields a newer one. */
export async function exchangeWithAccessTokenRetry(
  input: Parameters<typeof exchangeRelayAuthorization>[0],
  refreshAccessToken: RelaySessionBrokerOptions['refreshAccessToken']
): Promise<RelayAuthorization> {
  try {
    return await exchangeRelayAuthorization(input)
  } catch (error) {
    const rejected = error instanceof RelayHttpError && error.statusCode === 401
    if (!rejected || isBackgroundRefreshSuspended()) {
      throw error
    }
    const { accessToken } = await refreshAccessToken(input.accessToken)
    if (
      accessToken === null ||
      accessToken === input.accessToken ||
      isBackgroundRefreshSuspended()
    ) {
      throw error
    }
    return await exchangeRelayAuthorization({ ...input, accessToken })
  }
}

// A fault at the auth server can answer every connected desktop 401 at once; their sign-in
// refreshes must not all follow in the same second.
const REJECTED_TOKEN_SPREAD_MS = 30_000
// Left for the refresh and the second exchange before the relay token expires.
const REJECTED_TOKEN_RESERVE_MS = 15_000

function rejectedTokenDelayMs(expiresAt: number, now: number, random: () => number): number {
  const spare = Math.max(0, expiresAt - now - REJECTED_TOKEN_RESERVE_MS)
  return Math.min(Math.floor(random() * REJECTED_TOKEN_SPREAD_MS), spare)
}

// One renewal attempt: a fresh access token from the configured auth base, then a relay token from
// `authOrigin` (or the configured endpoint). 'refused': the account can no longer hold the relay.
export type RelayRenewal =
  | { kind: 'renewed'; authorization: RelayAuthorization }
  | { kind: 'refused'; hostCloseReason?: RelayHostCloseReason }
  | { kind: 'deferred' }

export async function renewRelayAuthorization(
  options: Pick<
    RelaySessionBrokerOptions,
    'authConfig' | 'refreshAccessToken' | 'keypair' | 'fetch' | 'isCurrent' | 'now' | 'random'
  >,
  authOrigin: string | undefined,
  /** The relay token a live control still runs on; undefined when there is nothing to wait behind. */
  liveUntil: number | undefined
): Promise<RelayRenewal> {
  if (isBackgroundRefreshSuspended()) {
    return { kind: 'deferred' }
  }
  const refresh = await options.refreshAccessToken()
  if (refresh.accessToken === null) {
    return { kind: 'refused', hostCloseReason: refresh.hostCloseReason }
  }
  if (!options.isCurrent()) {
    throw new StaleRelayBrokerError()
  }
  if (isBackgroundRefreshSuspended()) {
    return { kind: 'deferred' }
  }
  // Judged at the transport, so a malformed 2xx body or a local error never counts as unanswered.
  let unanswered = false
  const send = options.fetch ?? cloudSessionFetch
  const observedFetch: typeof globalThis.fetch = async (input, init) => {
    try {
      const response = await send(input, init)
      unanswered = response.status >= 500
      return response
    } catch (error) {
      unanswered = true
      throw error
    }
  }
  let refusal: RelayRenewal | null = null
  const refreshRejected = async (rejected?: string): Promise<RelayAccessTokenRefresh> => {
    if (liveUntil !== undefined) {
      const now = (options.now ?? Date.now)()
      const delay = rejectedTokenDelayMs(liveUntil, now, options.random ?? Math.random)
      await new Promise<void>((resolve) => setTimeout(resolve, delay).unref())
      if (isBackgroundRefreshSuspended()) {
        return { accessToken: null }
      }
    }
    const newer = await options.refreshAccessToken(rejected)
    if (newer.accessToken === null) {
      refusal = { kind: 'refused', hostCloseReason: newer.hostCloseReason }
    }
    return newer
  }
  try {
    const authorization = await exchangeWithAccessTokenRetry(
      {
        endpoint: authOrigin
          ? relayTokenEndpointAt(authOrigin)
          : options.authConfig.relayTokenEndpoint,
        accessToken: refresh.accessToken,
        keypair: options.keypair,
        fetch: observedFetch
      },
      refreshRejected
    )
    return { kind: 'renewed', authorization }
  } catch (error) {
    if (refusal) {
      return refusal
    }
    throw unanswered ? new RelayTokenUnansweredError(error) : error
  }
}

/** Delay before retrying a failed relay renewal, or null to give up (preserving Retry-After across sleep). */
export function relayRenewalRetryDelayMs(
  expiry: number,
  options: Pick<RelaySessionBrokerOptions, 'now' | 'random'>,
  error?: unknown
): number | null {
  const retrySource = error instanceof RelayTokenUnansweredError ? error.cause : error
  const retryAfterMs =
    retrySource instanceof RelayHttpError || retrySource instanceof OrcaCloudRequestError
      ? (retrySource.retryAfterMs ?? 0)
      : 0
  if (isBackgroundRefreshSuspended()) {
    return retryAfterMs
  }
  const now = (options.now ?? Date.now)()
  const random = options.random ?? Math.random
  return now <= expiry + 60_000
    ? Math.max(5_000 + Math.floor(random() * 10_001), retryAfterMs)
    : null
}
