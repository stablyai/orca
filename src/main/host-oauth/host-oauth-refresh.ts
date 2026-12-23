import {
  CredentialProtectionRefusedError,
  REFRESHED_SIGN_IN_UNSAVED_MESSAGE,
  assertCredentialSaveAllowed,
  isCredentialProtectionRefusal,
  isOsBackedCredentialProtectionRequired
} from '../../shared/secure-storage/credential-protection-requirement'
// A person's own OAuth login kept on this host (Linear's, Google's) stays usable without Orca Cloud:
// refreshed here when due or refused, one refresh per login at a time, and handed back to its owner
// to save, or to forget when the provider says the grant is gone.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import type { MainHttpClient } from '../network/http-client'
import { mainSessionFetch } from '../network/main-session-fetch'

const REFRESH_TIMEOUT_MS = 15_000

export type HostOAuthRefreshDeps = { now: () => number; request: MainHttpClient['fetch'] }
export const defaultHostOAuthRefreshDeps: HostOAuthRefreshDeps = {
  now: Date.now,
  request: mainSessionFetch
}

/** What a refresh needs from a saved login. `clientSecret` only for providers that require it. */
export type HostOAuthGrant = {
  refreshToken: string
  expiresAt: number
  clientId: string
  clientSecret?: string
}

export type HostOAuthRefreshed = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  /** Space-separated scopes, when the provider says. */
  scope?: string
}

/**
 * fresh: not due; refreshed: saved; offline: try again later; ended: the grant is gone;
 * superseded: the login was removed or replaced while the refresh ran, so nothing was written.
 */
export type HostOAuthRefreshOutcome =
  | 'none'
  | 'fresh'
  | 'refreshed'
  | 'offline'
  | 'ended'
  | 'superseded'

/** The provider's own words for a refused refresh (Google adds `error_subtype` and `error_description`). */
export type HostOAuthRefusal = { error: string; subtype?: string; description?: string }

export type HostOAuthRefresherConfig<TLogin> = {
  tokenUrl: string
  refreshAheadMs: number
  /** Errors that mean the grant is gone for good (always includes `invalid_grant`). */
  endedErrors?: readonly string[]
  /** A provider that rotates refresh tokens must return one; else the old one is kept. */
  rotates: boolean
  read: (id: string) => TLogin | null | Promise<TLogin | null>
  /** Null when the login has nothing to refresh with. */
  grantOf: (login: TLogin) => HostOAuthGrant | null
  /** Gets the login as saved now, never the one read before the request. */
  save: (id: string, login: TLogin, refreshed: HostOAuthRefreshed) => void | Promise<void>
  ended: (id: string, login: TLogin, refusal: HostOAuthRefusal) => void | Promise<void>
}

const TokenResponse = lazyZodSchema(() =>
  z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().positive(),
    scope: z.string().min(1).optional()
  })
)
// The provider's words are kept and shown, so they arrive as one plain, bounded line.
const ProviderText = lazyZodSchema(() =>
  z
    .string()
    .transform((text) => inlineUntrusted(text.replace(/\p{Cc}/gu, ' '), 200))
    .pipe(z.string().min(1))
)
const ErrorResponse = lazyZodSchema(() =>
  z.object({
    error: ProviderText,
    error_subtype: ProviderText.optional().catch(undefined),
    error_description: ProviderText.optional().catch(undefined)
  })
)

export type HostOAuthRefresher = {
  /** Refreshes when due, or now when the provider refused the token (force). */
  refresh: (
    id: string,
    deps?: HostOAuthRefreshDeps,
    force?: boolean
  ) => Promise<HostOAuthRefreshOutcome>
  isDue: (grant: Pick<HostOAuthGrant, 'expiresAt'>, now: number) => boolean
}

export function createHostOAuthRefresher<TLogin>(
  config: HostOAuthRefresherConfig<TLogin>
): HostOAuthRefresher {
  const running = new Map<string, Promise<HostOAuthRefreshOutcome>>()
  const ended = new Set(['invalid_grant', ...(config.endedErrors ?? [])])
  const isDue = (grant: Pick<HostOAuthGrant, 'expiresAt'>, now: number) =>
    grant.expiresAt - now <= config.refreshAheadMs

  async function refreshOnce(
    id: string,
    deps: HostOAuthRefreshDeps,
    force: boolean
  ): Promise<HostOAuthRefreshOutcome> {
    const login = await config.read(id)
    const grant = login ? config.grantOf(login) : null
    if (!login || !grant) {
      return 'none'
    }
    if (!force && !isDue(grant, deps.now())) {
      return 'fresh'
    }
    if (config.rotates && isOsBackedCredentialProtectionRequired()) {
      assertCredentialSaveAllowed('electron-sync')
    }
    let response: Response
    try {
      response = await deps.request(config.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: grant.refreshToken,
          client_id: grant.clientId,
          ...(grant.clientSecret ? { client_secret: grant.clientSecret } : {})
        }).toString(),
        signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS)
      })
    } catch {
      return 'offline'
    }
    const body: unknown = await response.json().catch(() => null)
    // A disconnect or a new sign-in during the request wins: only the grant this refresh used is written.
    const current = await config.read(id)
    if (!current || config.grantOf(current)?.refreshToken !== grant.refreshToken) {
      return 'superseded'
    }
    if (response.ok) {
      const tokens = TokenResponse.safeParse(body).data
      const refreshToken =
        tokens?.refresh_token ?? (config.rotates ? undefined : grant.refreshToken)
      if (!tokens || !refreshToken) {
        return 'offline'
      }
      try {
        await config.save(id, current, {
          accessToken: tokens.access_token,
          refreshToken,
          expiresAt: deps.now() + tokens.expires_in * 1000,
          ...(tokens.scope ? { scope: tokens.scope } : {})
        })
      } catch (error) {
        if (config.rotates && error instanceof Error && isCredentialProtectionRefusal(error)) {
          throw new CredentialProtectionRefusedError(REFRESHED_SIGN_IN_UNSAVED_MESSAGE)
        }
        throw error
      }
      return 'refreshed'
    }
    const refused = ErrorResponse.safeParse(body).data
    // invalid_grant arrives as a 400; a deleted client (invalid_client) can come as a 401.
    const gone =
      refused !== undefined &&
      ((response.status === 400 && ended.has(refused.error)) ||
        (response.status === 401 && (config.endedErrors ?? []).includes(refused.error)))
    if (gone) {
      await config.ended(id, current, {
        error: refused.error,
        ...(refused.error_subtype ? { subtype: refused.error_subtype } : {}),
        ...(refused.error_description ? { description: refused.error_description } : {})
      })
      return 'ended'
    }
    return 'offline'
  }

  const refresh: HostOAuthRefresher['refresh'] = async (
    id,
    deps = defaultHostOAuthRefreshDeps,
    force = false
  ) => {
    const current = running.get(id)
    if (!current) {
      const started = refreshOnce(id, deps, force).finally(() => running.delete(id))
      running.set(id, started)
      return started
    }
    const outcome = await current
    // A non-forced check that saw the token as fresh must not satisfy a concurrent forced refresh.
    if (force && outcome === 'fresh') {
      return refresh(id, deps, true)
    }
    return outcome
  }

  return { isDue, refresh }
}
