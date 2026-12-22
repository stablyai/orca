// What an app's MCP address needs before a bot can use it: nothing, Orca's own sign-in, a sign-in
// Orca can't make yet, or no answer worth deciding on. MCP authorization (2025-06-18) over RFC 9728
// protected-resource metadata and RFC 8414 / OIDC authorization-server metadata.
import type {
  AuthorizationServerMetadata,
  OAuthProtectedResourceMetadata
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { getMainHttpClient } from '../../network/http-client'
import { isSecureOAuthEndpoint, secureOAuthFetch, type OAuthFetch } from './secure-oauth-fetch'
import type { AddressLookup } from './oauth-endpoint-address'
import { answersInitialize, type BotToolServerInfo } from './mcp-initialize-answer'

/** Where an app signs Orca in, as discovery found it. */
export type BotToolAuthServer = {
  issuer: string
  metadata: AuthorizationServerMetadata
  /** The resource indicator to send, verbatim (RFC 8707). */
  resource: string
  resourceMetadataUrl?: string
  scope?: string
}

export type BotToolAuthNeed =
  /** The app answered an MCP request without a sign-in and names no authorization server. */
  | { kind: 'none' }
  | ({ kind: 'oauth' } & BotToolAuthServer)
  /** It needs a sign-in Orca can't make yet: no client ID metadata document, no registration. */
  | { kind: 'unsupported' }
  /** No answer to decide on: unreachable, a server error, or not an MCP server. Try again later. */
  | { kind: 'unavailable' }

export type BotToolDiscoveryOptions = {
  signal?: AbortSignal
  lookup?: AddressLookup
  fetch?: OAuthFetch
  /** An already-saved tool's server: a 400/403 refusal without OAuth metadata is key-only (`unsupported`), not `unavailable`. */
  clientRefusalIsUnsupported?: boolean
  /** Gets the server's own info when it answered `initialize` without a sign-in. */
  onServerInfo?: (info: BotToolServerInfo) => void
}

const PROBE_DEADLINE_MS = 15_000
/** Busy or failing: says nothing about whether the app wants a sign-in. */
const transient = (status: number): boolean => status >= 500 || status === 408 || status === 429

async function latestProtocolVersion(): Promise<string> {
  const { LATEST_PROTOCOL_VERSION } = await import('@modelcontextprotocol/sdk/types.js')
  return LATEST_PROTOCOL_VERSION
}

class Unavailable extends Error {}

const SESSION_END_DEADLINE_MS = 3_000

/** An MCP `initialize`, with `token` when given; never follows a redirect, which could leak it. */
async function probe(url: string, options: BotToolDiscoveryOptions, token?: string) {
  const send =
    options.fetch ??
    ((target: string | URL, init?: RequestInit) => getMainHttpClient().fetch(String(target), init))
  const within = (ms: number) =>
    AbortSignal.any([AbortSignal.timeout(ms), options.signal].filter((s): s is AbortSignal => !!s))
  const signal = within(PROBE_DEADLINE_MS)
  const protocolVersion = await latestProtocolVersion()
  const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}
  let response: Response
  try {
    response = await send(url, {
      method: 'POST',
      redirect: 'manual',
      credentials: 'omit',
      signal,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': protocolVersion,
        ...auth
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: 'Orca', version: '1' }
        }
      })
    })
  } catch {
    throw new Unavailable()
  }
  const challenge =
    response.status === 401
      ? (await import('@modelcontextprotocol/sdk/client/auth.js')).extractWWWAuthenticateParams(
          response
        )
      : {}
  const ok = response.status >= 200 && response.status < 300
  const result = ok ? await answersInitialize(response).catch(() => null) : null
  await response.body?.cancel().catch(() => undefined)
  const session = ok ? response.headers.get('mcp-session-id') : null
  if (session) {
    // Nothing else owns the session this probe opened: end it (MCP Streamable HTTP), best effort.
    void send(url, {
      method: 'DELETE',
      redirect: 'manual',
      credentials: 'omit',
      signal: within(SESSION_END_DEADLINE_MS),
      headers: {
        'mcp-session-id': session,
        // The version the server chose; the one asked for when its answer didn't parse.
        'mcp-protocol-version': result?.protocolVersion ?? protocolVersion,
        ...auth
      }
    }).then(
      (ended) => ended.body?.cancel().catch(() => undefined),
      () => undefined
    )
  }
  return {
    status: response.status,
    mcp: result !== null,
    serverInfo: result?.serverInfo,
    challenge
  }
}

/** The server's own info from one `initialize` with `token`, sent only over HTTPS to the exact URL it was granted for. */
export async function signedInServerInfo(
  url: string,
  token: string,
  grantedUrl: string,
  options: BotToolDiscoveryOptions = {}
): Promise<BotToolServerInfo | null> {
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.href !== new URL(grantedUrl).href) {
    return null
  }
  const answer = await probe(target.href, options, token)
  return answer.mcp ? (answer.serverInfo ?? null) : null
}

/**
 * The authorization server's metadata, only when the document names the issuer it was fetched for
 * (RFC 8414 §3.3): one naming another server must not lend it its endpoints. Undefined when the
 * server publishes none or it names another issuer.
 */
export async function issuerMetadata(
  issuer: string,
  fetchFn: OAuthFetch
): Promise<AuthorizationServerMetadata | undefined> {
  const [{ discoverAuthorizationServerMetadata }, protocolVersion] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/auth.js'),
    latestProtocolVersion()
  ])
  const metadata = await discoverAuthorizationServerMetadata(issuer, {
    fetchFn,
    protocolVersion
  })
  return metadata?.issuer === issuer ? metadata : undefined
}

/**
 * Whether the server takes a client ID metadata document (MCP 2025-11-25) from a public client:
 * Orca's names no secret, so the token endpoint must accept `none` (RFC 8414's default is a secret).
 */
export const takesClientMetadataDocument = (metadata: AuthorizationServerMetadata): boolean =>
  metadata.client_id_metadata_document_supported === true &&
  metadata.token_endpoint_auth_methods_supported?.includes('none') === true

/**
 * Whether Orca signs in with its client ID metadata document: only where the server can't register
 * Orca. MCP (2025-11-25) prefers the document, but a server that registers Orca today keeps doing so
 * until the document is known to be served.
 */
export const usesClientMetadataDocument = (metadata: AuthorizationServerMetadata): boolean =>
  !metadata.registration_endpoint && takesClientMetadataDocument(metadata)

/** Sorts an app's address into what it needs. Never registers, and never sends a credential. */
export async function discoverBotToolAuth(
  url: string,
  options: BotToolDiscoveryOptions = {}
): Promise<BotToolAuthNeed> {
  const parsed = new URL(url)
  const secure = isSecureOAuthEndpoint(parsed)
  if (!secure && (parsed.protocol !== 'http:' || options.clientRefusalIsUnsupported === true)) {
    return { kind: 'unsupported' }
  }
  try {
    const answer = await probe(url, options)
    if (answer.serverInfo) {
      options.onServerInfo?.(answer.serverInfo)
    }
    if (transient(answer.status)) {
      return { kind: 'unavailable' }
    }
    const open = answer.status >= 200 && answer.status < 300 && answer.mcp
    if (!secure) {
      return open
        ? { kind: 'none' }
        : answer.status === 401 || answer.status === 403
          ? { kind: 'unsupported' }
          : { kind: 'unavailable' }
    }
    const clientRefusal =
      options.clientRefusalIsUnsupported === true &&
      (answer.status === 400 || answer.status === 403)
    if (!open && answer.status !== 401 && !clientRefusal) {
      // A 404, a refusal or a web page is not an MCP server answering without a sign-in.
      return { kind: 'unavailable' }
    }
    // Some apps list tools to anyone and ask for a sign-in only when one runs: metadata decides.
    const server = await findAuthServer(
      url,
      answer.challenge,
      options,
      answer.status === 401 || clientRefusal
    )
    if (server === 'none') {
      return open ? { kind: 'none' } : { kind: 'unsupported' }
    }
    if (
      server === 'unsupported' ||
      (!server.metadata.registration_endpoint && !takesClientMetadataDocument(server.metadata))
    ) {
      return { kind: 'unsupported' }
    }
    return { kind: 'oauth', ...server }
  } catch {
    // Unreachable, timed out, or a document that isn't metadata: nothing to decide on yet.
    return { kind: 'unavailable' }
  }
}

/**
 * The authorization server the app names, 'none' when it names none, or 'unsupported' when what it
 * names can't be used. `required`: the app refused an unauthenticated request, so a missing metadata
 * document falls back to its own origin (MCP 2025-03-26) instead of meaning "no sign-in".
 */
export async function findAuthServer(
  url: string,
  challenge: { resourceMetadataUrl?: URL; scope?: string },
  options: BotToolDiscoveryOptions,
  required: boolean
): Promise<BotToolAuthServer | 'none' | 'unsupported'> {
  const fetchFn = secureOAuthFetch({
    resource: url,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.lookup ? { lookup: options.lookup } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {})
  })
  let resourceMetadata: OAuthProtectedResourceMetadata | undefined
  let status: number | null = null
  const watched: OAuthFetch = async (target, init) => {
    const response = await fetchFn(target, init)
    status = response.status
    return response
  }
  const [
    { discoverOAuthProtectedResourceMetadata },
    { checkResourceAllowed, resourceUrlFromServerUrl },
    protocolVersion
  ] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/auth.js'),
    import('@modelcontextprotocol/sdk/shared/auth-utils.js'),
    latestProtocolVersion()
  ])
  try {
    resourceMetadata = await discoverOAuthProtectedResourceMetadata(
      url,
      {
        protocolVersion,
        ...(challenge.resourceMetadataUrl
          ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
          : {})
      },
      watched
    )
  } catch {
    // Only a clear answer (a 404 or another refusal below 500) means "no metadata".
    if (status === null || transient(status)) {
      throw new Unavailable()
    }
    resourceMetadata = undefined
  }
  const named = resourceMetadata?.authorization_servers?.[0]
  if (!named && !required) {
    return 'none'
  }
  const requested = resourceUrlFromServerUrl(url)
  if (
    resourceMetadata &&
    !checkResourceAllowed({
      requestedResource: requested,
      configuredResource: resourceMetadata.resource
    })
  ) {
    // Metadata for another resource: a token for it must never be spent here (RFC 9728 §3.3).
    return 'unsupported'
  }
  const issuer = named ?? new URL(url).origin
  if (!isSecureOAuthEndpoint(new URL(issuer))) {
    return 'unsupported'
  }
  let metadata: AuthorizationServerMetadata | undefined
  try {
    metadata = await issuerMetadata(issuer, fetchFn)
  } catch {
    throw new Unavailable()
  }
  if (!metadata) {
    return 'unsupported'
  }
  const scope = challenge.scope ?? resourceMetadata?.scopes_supported?.join(' ')
  return {
    issuer,
    metadata,
    resource: resourceMetadata?.resource ?? requested.href,
    ...(challenge.resourceMetadataUrl
      ? { resourceMetadataUrl: challenge.resourceMetadataUrl.href }
      : {}),
    ...(scope ? { scope } : {})
  }
}
