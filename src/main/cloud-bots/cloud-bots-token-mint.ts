// Bots tokens (DESIGN 6.1): short-lived JWTs for the connector's /v1/cloud-bots routes, minted by
// auth from this computer's Orca Cloud session for one account and one team. Never logged.
import { z } from 'zod'
import { cleanCloudServiceUrl } from '../../shared/network/cloud-service-url'
import type { CloudBotsFailure } from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import {
  readFreshOrcaCloudSession,
  refreshAfterRejectedAccessToken
} from '../orca-profiles/cloud-session/profile-cloud-session-refresh'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'

/** The account and team a token is for; a token never serves any other pair. */
export type BotsIdentity = { userId: string; orgId: string }

export type BotsToken = { token: string; expiresAt: number }

export type BotsTokenMintResult =
  | { ok: true; value: BotsToken }
  | { ok: false; error: CloudBotsFailure }

export type BotsTokenMint = (identity: BotsIdentity) => Promise<BotsTokenMintResult>

// The one place the mint's answer is read (shape pending auth's WS-0c confirmation).
const BotsTokenResponse = z.object({
  botsToken: z
    .string()
    .min(1)
    .max(8 * 1024),
  expiresAt: z.number().int().positive()
})
const RefusalBody = z.looseObject({
  error: z.union([z.string(), z.looseObject({ code: z.string() })]).optional()
})

const MINT_TIMEOUT_MS = 15_000

/** Auth's 403 codes for the mint (WS-0c, docs/cloud-bots-auth.md); anything else reads as off. */
const MINT_403: Readonly<Record<string, CloudBotsFailure['code']>> = {
  bots_not_entitled: 'not_available',
  org_required: 'team_required',
  not_a_member: 'not_member',
  desktop_session_required: 'signed_out',
  mfa_required: 'mfa_required'
}
/** A token this close to expiry is minted again rather than sent. */
const EXPIRY_SKEW_MS = 30_000

export function botsTokenEndpoint(
  authConfig: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>,
  env: NodeJS.ProcessEnv,
  packaged: boolean
): string {
  return (
    cleanCloudServiceUrl(env.ORCA_CLOUD_BOTS_TOKEN_URL, !packaged) ??
    new URL('/v1/desktop/auth/bots-token', `${authConfig.apiBaseUrl}/`).toString()
  )
}

/** The active profile's account and team, or null when signed out or on a personal account. */
export function activeBotsIdentity(userDataPath: string): BotsIdentity | null {
  const cloud = ensureActiveOrcaProfile(userDataPath).profile.cloud
  return cloud?.userId && cloud.activeOrgId
    ? { userId: cloud.userId, orgId: cloud.activeOrgId }
    : null
}

const SIGNED_OUT: BotsTokenMintResult = { ok: false, error: { code: 'signed_out', status: 401 } }
const UNREACHABLE: BotsTokenMintResult = { ok: false, error: { code: 'unreachable', status: null } }

export async function postMint(
  endpoint: string,
  session: OrcaCloudSession,
  identity: BotsIdentity,
  fetchImpl: typeof globalThis.fetch
): Promise<BotsTokenMintResult> {
  let response: Response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({ orgId: identity.orgId }),
      redirect: 'manual',
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS)
    })
  } catch {
    return UNREACHABLE
  }
  const body: unknown = await response.json().catch(() => null)
  if (response.ok) {
    const parsed = BotsTokenResponse.safeParse(body)
    return parsed.success
      ? { ok: true, value: { token: parsed.data.botsToken, expiresAt: parsed.data.expiresAt } }
      : UNREACHABLE
  }
  const refusal = RefusalBody.safeParse(body)
  const raw = refusal.success ? refusal.data.error : undefined
  const code = typeof raw === 'string' ? raw : raw?.code
  if (response.status === 401) {
    return { ok: false, error: { code: 'unauthenticated', status: 401 } }
  }
  if (response.status === 403) {
    return { ok: false, error: { code: MINT_403[code ?? ''] ?? 'not_available', status: 403 } }
  }
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'))
    return {
      ok: false,
      error: {
        code: 'rate_limited',
        status: 429,
        retryable: true,
        ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterMs: seconds * 1000 } : {})
      }
    }
  }
  if (code === 'directory_unavailable') {
    // The identity provider couldn't confirm the role; auth never mints a role-less token.
    return { ok: false, error: { code: 'unavailable', status: response.status, retryable: true } }
  }
  return { ok: false, error: { code: 'unreachable', status: response.status } }
}

/**
 * Mints only for the profile's current account and team; a switch mid-mint answers signed_out.
 * One fresh session is tried after a bare 401, as every Orca Cloud call does.
 */
export function desktopBotsTokenMint(
  authConfig: OrcaCloudAuthConfig,
  userDataPath: string,
  endpoint: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): BotsTokenMint {
  const stillActive = (identity: BotsIdentity): boolean => {
    const now = activeBotsIdentity(userDataPath)
    return now?.userId === identity.userId && now.orgId === identity.orgId
  }
  return async (identity) => {
    if (!stillActive(identity)) {
      return SIGNED_OUT
    }
    const active = ensureActiveOrcaProfile(userDataPath)
    try {
      const fresh = await readFreshOrcaCloudSession(authConfig, active, userDataPath)
      if (fresh.status !== 'found') {
        return SIGNED_OUT
      }
      let answer = await postMint(endpoint, fresh.session, identity, fetchImpl)
      if (!answer.ok && answer.error.code === 'unauthenticated') {
        const refreshed = await refreshAfterRejectedAccessToken(
          authConfig,
          active,
          userDataPath,
          fresh.session
        )
        if (refreshed.status === 'reconnect-required') {
          return SIGNED_OUT
        }
        if (refreshed.status === 'found') {
          answer = await postMint(endpoint, refreshed.session, identity, fetchImpl)
        }
      }
      return stillActive(identity) ? answer : SIGNED_OUT
    } catch {
      return UNREACHABLE
    }
  }
}

export type BotsTokenCache = {
  /** A live token for the current identity, minting when none is cached. */
  get(): Promise<
    { ok: true; identity: BotsIdentity; token: string } | { ok: false; error: CloudBotsFailure }
  >
  /** Drops `token` (the connector refused it) so the next get mints again. */
  invalidate(token: string): void
}

/** One cached token per (account, team); a switch never reuses the other pair's. */
export function createBotsTokenCache(deps: {
  identity: () => BotsIdentity | null
  mint: BotsTokenMint
  now?: () => number
}): BotsTokenCache {
  const now = deps.now ?? Date.now
  let cached: { key: string; token: BotsToken } | null = null
  const inflight = new Map<string, Promise<BotsTokenMintResult>>()
  return {
    async get() {
      const identity = deps.identity()
      if (!identity) {
        return { ok: false, error: { code: 'signed_out', status: 401 } }
      }
      const key = `${identity.userId}\u0000${identity.orgId}`
      if (cached?.key === key && cached.token.expiresAt - EXPIRY_SKEW_MS > now()) {
        return { ok: true, identity, token: cached.token.token }
      }
      let pending = inflight.get(key)
      if (!pending) {
        pending = deps.mint(identity).finally(() => inflight.delete(key))
        inflight.set(key, pending)
      }
      const minted = await pending
      if (!minted.ok) {
        return minted
      }
      cached = { key, token: minted.value }
      return { ok: true, identity, token: minted.value.token }
    },
    invalidate(token) {
      if (cached?.token.token === token) {
        cached = null
      }
    }
  }
}
