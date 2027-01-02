// A sign-in to a bot's app in the user's browser: registration, PKCE and the code exchange, owned by
// the caller that started it, spent once, and expiring.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { startAuthorization as StartAuthorizationFn } from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js'
import {
  commitBotToolOAuth,
  readBotToolOAuth,
  type BotToolOAuthEntry,
  type BotToolOAuthRecord
} from '../tools/bot-tool-credentials'
import { botToolUrlOf } from '../tools/bot-tools-path'
import { discoverBotToolAuth, type BotToolAuthServer } from './bot-tool-oauth-discovery'
import { documentClient } from './bot-tool-oauth-document'
import { isSecureOAuthEndpoint, type OAuthFetch } from './secure-oauth-fetch'
import {
  ATTEMPT_TTL_MS,
  BotToolSignInError,
  ORCA_CLIENT_METADATA_URL,
  TOKEN_DEADLINE_MS,
  discoveryOptions,
  extra,
  fetchFor,
  inTransaction,
  now,
  sameClient,
  sameIssuer,
  signInToStart,
  type BotToolOAuthKey
} from './bot-tool-oauth'
import { revokeTokens } from './bot-tool-oauth-revoke'
import {
  authorizableScope,
  declaresNoScope,
  registrationCovers,
  scopeTokens,
  withRegisteredScope
} from './bot-tool-oauth-scope'

/**
 * One sign-in waiting for the browser. The caller that started it owns it: the callback that
 * finishes it must present its `state`, and it expires. The PKCE verifier lives only in memory.
 */
export type BotToolSignInAttempt = {
  readonly key: BotToolOAuthKey
  /** Names the attempt to its caller; not the OAuth `state`, which only the browser carries. */
  readonly id: string
  readonly state: string
  readonly authorizationUrl: string
  readonly redirectUri: string
  readonly issuer: string
  readonly expiresAt: number
  /** Ends the attempt: its exchange, if running, is aborted and never commits. */
  cancel(): void
  /** Spends the code once; resolves after the tokens are stored. */
  complete(answer: { code: string; iss?: string | null }): Promise<void>
  /**
   * Whether a callback query is this attempt's well-formed return: every parameter once (RFC 6749
   * §4.1.2), exactly one of `code` and `error`, and its own `state`. Anything else is ignored by the
   * caller and spends nothing, so a stray, forged or mangled return can't end a sign-in.
   */
  owns(query: URLSearchParams): boolean
  /** Finishes from the callback query of a hit `owns` accepted; `error=` is read only after that. */
  completeFromCallback(query: URLSearchParams): Promise<void>
}

/** What Orca registers as: a public native client (RFC 8252) for one exact redirect. */
function clientMetadata(redirectUri: string, metadata: AuthorizationServerMetadata) {
  const methods = metadata.token_endpoint_auth_methods_supported
  const method = methods?.includes('none')
    ? 'none'
    : methods?.includes('client_secret_post') && !methods.includes('client_secret_basic')
      ? 'client_secret_post'
      : undefined
  return {
    client_name: 'Orca',
    redirect_uris: [redirectUri],
    response_types: ['code'],
    ...(method ? { token_endpoint_auth_method: method } : {})
  } satisfies OAuthClientMetadata
}

/** The scope to ask for, with `offline_access` added only where the server offers it. */
function requestedScope(server: BotToolAuthServer): string | undefined {
  const scope = server.scope?.trim()
  if (!scope || !server.metadata.scopes_supported?.includes('offline_access')) {
    return scope || undefined
  }
  return scopeTokens(scope).includes('offline_access') ? scope : `${scope} offline_access`
}

/**
 * Registers Orca for `scope`. After an OAuth error (e.g. `invalid_client_metadata`) it asks again
 * without `refresh_token`, where the server's list omits it, then without a scope. A server that
 * `declaresNone` is asked without a scope first, and for `scope` only after it refuses that.
 */
async function registerOrcaClient(
  server: BotToolAuthServer,
  redirectUri: string,
  scope: string | undefined,
  declaresNone: boolean,
  fetchFn: OAuthFetch
): Promise<OAuthClientInformationMixed> {
  const [{ registerClient }, { OAuthError }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/auth.js'),
    import('@modelcontextprotocol/sdk/server/auth/errors.js')
  ])
  const client = clientMetadata(redirectUri, server.metadata)
  // Some servers accept `refresh_token` without listing it, so both grants are asked for first.
  const grantSets = [['authorization_code', 'refresh_token']]
  if (server.metadata.grant_types_supported?.includes('refresh_token') === false) {
    grantSets.push(['authorization_code'])
  }
  const scopes = declaresNone ? [undefined, scope] : [scope, undefined]
  for (const registeredScope of scope ? scopes : [undefined]) {
    for (const grantTypes of grantSets) {
      try {
        const registered = await registerClient(server.issuer, {
          metadata: server.metadata,
          clientMetadata: { ...client, grant_types: grantTypes },
          scope: registeredScope,
          fetchFn
        })
        return withRegisteredScope(registered, registeredScope)
      } catch (error) {
        if (!(error instanceof OAuthError)) {
          throw new BotToolSignInError('unsupported')
        }
      }
    }
  }
  throw new BotToolSignInError('unsupported')
}

/** Google issues a refresh token only for an offline request with consent. */
function withProviderOfflineAccess(url: URL): URL {
  if (url.origin !== 'https://accounts.google.com' || url.searchParams.has('access_type')) {
    return url
  }
  const next = new URL(url)
  next.searchParams.set('access_type', 'offline')
  if (!next.searchParams.has('prompt')) {
    next.searchParams.set('prompt', 'consent')
  }
  return next
}

/**
 * Starts a sign-in for the bot's tool. `redirectUri` is the caller's listener, already bound: it
 * stays fixed for the attempt, and the registration is made for exactly it.
 */
export async function beginBotToolSignIn(
  key: BotToolOAuthKey,
  { redirectUri, signal }: { redirectUri: string; signal?: AbortSignal }
): Promise<BotToolSignInAttempt> {
  const entry = signInToStart(key, readBotToolOAuth(key.folder, key.credentialId))
  if (!entry) {
    throw new BotToolSignInError('no-tool')
  }
  const need = await discoverBotToolAuth(entry.url, discoveryOptions(signal))
  if (need.kind === 'unavailable') {
    throw new BotToolSignInError('unavailable', need.privateOrigin)
  }
  if (need.kind !== 'oauth') {
    throw new BotToolSignInError('unsupported')
  }
  const fetchFn = fetchFor(entry.url, signal)
  const stored = entry.record
  const wanted = requestedScope(need)
  const declaresNone = declaresNoScope(need.metadata)
  // Orca's document where it signs in with one, else a registration: reused only for the issuer and
  // exact redirect it was made for, and only if it holds every scope now wanted.
  const client: OAuthClientInformationMixed =
    (await documentClient(need.metadata, signal)) ??
    (stored.client &&
    stored.client.client_id !== ORCA_CLIENT_METADATA_URL &&
    stored.issuer &&
    sameIssuer(stored.issuer, need.issuer) &&
    stored.redirectUri === redirectUri &&
    registrationCovers(stored.client, wanted, declaresNone)
      ? stored.client
      : await registerOrcaClient(need, redirectUri, wanted, declaresNone, fetchFn))
  const { startAuthorization } = await import('@modelcontextprotocol/sdk/client/auth.js')
  const scope = authorizableScope(client, wanted)
  const state = randomBytes(32).toString('base64url')
  let started: Awaited<ReturnType<typeof StartAuthorizationFn>>
  try {
    started = await startAuthorization(need.issuer, {
      metadata: need.metadata,
      clientInformation: client,
      redirectUrl: redirectUri,
      state,
      resource: need.resource,
      ...(scope ? { scope } : {})
    })
  } catch {
    // No S256 or no `code` response type: OAuth 2.1 requires both.
    throw new BotToolSignInError('unsupported')
  }
  const authorizationUrl = withProviderOfflineAccess(started.authorizationUrl)
  // The address comes from the app's own metadata; only a web page (or this machine) may open.
  if (!isSecureOAuthEndpoint(authorizationUrl)) {
    throw new BotToolSignInError('unsupported')
  }
  return makeAttempt(key, entry, need, {
    client,
    state,
    redirectUri,
    codeVerifier: started.codeVerifier,
    authorizationUrl: authorizationUrl.href,
    ...(scope ? { scope } : {})
  })
}

function makeAttempt(
  key: BotToolOAuthKey,
  entry: BotToolOAuthEntry,
  server: BotToolAuthServer,
  started: {
    client: OAuthClientInformationMixed
    state: string
    redirectUri: string
    codeVerifier: string
    authorizationUrl: string
    scope?: string
  }
): BotToolSignInAttempt {
  const controller = new AbortController()
  const expiresAt = now() + ATTEMPT_TTL_MS
  let spent = false
  const attempt: BotToolSignInAttempt = {
    key,
    id: randomBytes(12).toString('base64url'),
    state: started.state,
    authorizationUrl: started.authorizationUrl,
    redirectUri: started.redirectUri,
    issuer: server.issuer,
    expiresAt,
    cancel: () => controller.abort(),
    complete: async ({ code, iss }) => {
      if (spent) {
        throw new BotToolSignInError('superseded')
      }
      spent = true
      if (controller.signal.aborted) {
        throw new BotToolSignInError('cancelled')
      }
      if (now() > expiresAt) {
        throw new BotToolSignInError('expired')
      }
      // RFC 9207: a server that sends `iss` names itself; a wrong one is a mix-up attack.
      const issRequired =
        extra(server.metadata).authorization_response_iss_parameter_supported === true
      if ((iss ?? null) === null ? issRequired : !sameIssuer(iss!, server.issuer)) {
        throw new BotToolSignInError('issuer-mismatch')
      }
      const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(TOKEN_DEADLINE_MS)])
      let tokens: OAuthTokens
      try {
        const { exchangeAuthorization } = await import('@modelcontextprotocol/sdk/client/auth.js')
        tokens = await exchangeAuthorization(server.issuer, {
          metadata: server.metadata,
          clientInformation: started.client,
          authorizationCode: code,
          codeVerifier: started.codeVerifier,
          redirectUri: started.redirectUri,
          resource: server.resource,
          fetchFn: fetchFor(entry.url, deadline)
        })
      } catch {
        throw new BotToolSignInError(controller.signal.aborted ? 'cancelled' : 'refused')
      }
      const record: BotToolOAuthRecord = {
        resource: server.resource,
        issuer: server.issuer,
        ...(server.resourceMetadataUrl ? { resourceMetadataUrl: server.resourceMetadataUrl } : {}),
        ...(started.scope ? { scope: started.scope } : {}),
        client: started.client,
        redirectUri: started.redirectUri,
        tokens,
        obtainedAt: now()
      }
      const seen: { replaced?: BotToolOAuthRecord; removed?: boolean } = {}
      const committed = await inTransaction(key, async () => {
        // A lost login has no address of its own to compare, so the tools file says it is still ours.
        const isLostHere =
          key.lost !== undefined && (await botToolUrlOf(key.folder, key.credentialId)) === entry.url
        const change = (stored: BotToolOAuthEntry | null) => {
          const current = stored ?? (isLostHere ? entry : null)
          seen.removed = !current || current.url !== entry.url
          // Removed, signed out, re-pointed or signed in again since this attempt began: not ours.
          if (
            !current ||
            controller.signal.aborted ||
            seen.removed ||
            (key.lost && stored) ||
            current.grant !== entry.grant
          ) {
            return undefined
          }
          seen.replaced = current.record
          return { url: current.url, grant: current.grant + 1, record }
        }
        return commitBotToolOAuth(key.folder, key.credentialId, change, {
          lostEnvelope: key.lost?.envelope
        })
      }).catch((error: unknown) => {
        // A key was saved for the tool meanwhile, so this sign-in has nothing left to hold.
        if (
          error instanceof BotFailureError &&
          error.data.botFailure.code === 'toolSignInManaged'
        ) {
          seen.removed = true
          return undefined
        }
        throw error
      })
      if (!committed) {
        // Revoked only when nothing else holds the tool: some servers end every grant a client
        // has for a user on one revocation, which would end a newer sign-in too.
        // Unset: another entry that doesn't open here took the lost one's place. It may be a newer
        // sign-in, which only Orca's shared client id would end along with this one.
        const isOursAlone =
          seen.removed ??
          (key.lost !== undefined && started.client.client_id !== ORCA_CLIENT_METADATA_URL)
        if (isOursAlone) {
          void revokeTokens(entry.url, record)
        }
        throw new BotToolSignInError(controller.signal.aborted ? 'cancelled' : 'superseded')
      }
      // The sign-in it replaced ends too, unless it holds the same client (see above).
      const old = seen.replaced
      if (old?.tokens && !sameClient(old, { client: started.client, issuer: server.issuer })) {
        void revokeTokens(entry.url, old)
      }
    },
    owns: (query) => {
      const names = [...query.keys()]
      if (new Set(names).size !== names.length || query.has('code') === query.has('error')) {
        return false
      }
      const given = Buffer.from(query.get('state') ?? '')
      const expected = Buffer.from(started.state)
      return given.length === expected.length && timingSafeEqual(given, expected)
    },
    completeFromCallback: async (query) => {
      if (!attempt.owns(query)) {
        throw new BotToolSignInError('superseded')
      }
      if (query.has('error')) {
        spent = true
        controller.abort()
        throw new BotToolSignInError(query.get('error') === 'access_denied' ? 'denied' : 'refused')
      }
      await attempt.complete({ code: query.get('code') ?? '', iss: query.get('iss') })
    }
  }
  return attempt
}

/**
 * A new tool's sign-in, signed out; its tokens come from `beginBotToolSignIn`. Queues behind the
 * folder's transactions, so never call it inside one: add a tool with its sign-in through
 * `changeBotToolServers(..., new Map([[id, { url, signIn: true }]]))` instead.
 */
export function createBotToolSignIn(key: BotToolOAuthKey, url: string): Promise<void> {
  return inTransaction(key, () => {
    commitBotToolOAuth(key.folder, key.credentialId, (current) =>
      current ? undefined : { url, grant: 0, record: { resource: url } }
    )
  })
}
