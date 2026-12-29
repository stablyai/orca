// What an app's MCP address needs before a bot can use it: nothing, Orca's own sign-in, a sign-in
// Orca can't make yet, or no answer worth deciding on. MCP authorization (2025-06-18) over RFC 9728
// protected-resource metadata and RFC 8414 / OIDC authorization-server metadata.
import { BoundedMap } from '#shared/collections/bounded-map'
import type {
  AuthorizationServerMetadata,
  OAuthProtectedResourceMetadata
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { InitializeResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../../network/http-client'
import {
  OAuthFetchRefused,
  isSecureOAuthEndpoint,
  secureOAuthFetch,
  type OAuthFetch
} from './secure-oauth-fetch'
import type { AddressLookup } from './oauth-endpoint-address'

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
  | {
      kind: 'unavailable'
      /** The sign-in server refused for its private address while the app is public. */
      privateOrigin?: string
    }

export type BotToolDiscoveryOptions = {
  signal?: AbortSignal
  lookup?: AddressLookup
  fetch?: OAuthFetch
  /** An already-saved tool's server: a 400/403 refusal without OAuth metadata is key-only (`unsupported`), not `unavailable`. */
  clientRefusalIsUnsupported?: boolean
}

const PROBE_DEADLINE_MS = 15_000
const END_SESSION_DEADLINE_MS = 5_000
/** Whether the app at an address gives every client the same session id. */
const sharesSessionId = new BoundedMap<string, boolean>({ maxEntries: 256 })
/** Busy or failing: says nothing about whether the app wants a sign-in. */
const transient = (status: number): boolean => status >= 500 || status === 408 || status === 429

async function latestProtocolVersion(): Promise<string> {
  const { LATEST_PROTOCOL_VERSION } = await import('@modelcontextprotocol/sdk/types.js')
  return LATEST_PROTOCOL_VERSION
}

class Unavailable extends Error {}

type SessionRequest = {
  send: OAuthFetch
  url: string
  signal: AbortSignal
  authorization?: string
}

function initialize({ send, url, signal, authorization }: SessionRequest, protocolVersion: string) {
  return send(url, {
    method: 'POST',
    redirect: 'manual',
    credentials: 'omit',
    signal,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': protocolVersion,
      ...(authorization ? { authorization } : {})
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
}

async function endSession({ send, url, signal, authorization }: SessionRequest, sessionId: string) {
  const ended = await send(url, {
    method: 'DELETE',
    redirect: 'manual',
    credentials: 'omit',
    signal,
    // No protocol version: an older app may refuse the one Orca asked for.
    headers: {
      'mcp-session-id': sessionId,
      ...(authorization ? { authorization } : {})
    }
  })
  await ended.body?.cancel()
}

/**
 * The check needs only the answer to its `initialize`; without a DELETE the app keeps the session.
 * Some apps give every client one id, where a DELETE would end an agent's live session, so the
 * first session at an address is compared with a second one.
 */
async function endCheckSession(
  request: SessionRequest,
  sessionId: string,
  protocolVersion: string
): Promise<void> {
  const opened = [sessionId]
  if (!sharesSessionId.has(request.url)) {
    const second = await initialize(request, protocolVersion)
    await second.body?.cancel()
    const secondId = second.headers.get('mcp-session-id')
    if (!secondId) {
      return
    }
    sharesSessionId.set(request.url, secondId === sessionId)
    opened.push(secondId)
  }
  if (!sharesSessionId.get(request.url)) {
    await Promise.allSettled(opened.map((id) => endSession(request, id)))
  }
}

/**
 * Closes authenticated check sessions only after fresh proof for this sign-in that the server
 * assigns distinct disposable IDs, so a stale cache entry can never delete a shared live session.
 */
async function endAuthenticatedCheckSession(
  request: SessionRequest,
  sessionId: string,
  protocolVersion: string
): Promise<void> {
  const second = await initialize(request, protocolVersion)
  await second.body?.cancel().catch(() => undefined)
  const secondId = second.headers.get('mcp-session-id')
  if (!secondId || secondId === sessionId) {
    return
  }
  await Promise.allSettled([endSession(request, sessionId), endSession(request, secondId)])
}

/** An unauthenticated MCP `initialize`: its status, and the challenge a 401 carries. */
async function probe(url: string, options: BotToolDiscoveryOptions) {
  const send =
    options.fetch ??
    ((target: string | URL, init?: RequestInit) => getMainHttpClient().fetch(String(target), init))
  const signal = AbortSignal.any(
    [AbortSignal.timeout(PROBE_DEADLINE_MS), options.signal].filter((s): s is AbortSignal => !!s)
  )
  const protocolVersion = await latestProtocolVersion()
  let response: Response
  try {
    response = await initialize({ send, url, signal }, protocolVersion)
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
  const mcp = ok ? await answersInitialize(response).catch(() => false) : false
  await response.body?.cancel().catch(() => undefined)
  const sessionId = response.headers.get('mcp-session-id')
  if (ok && sessionId) {
    // Nothing waits on it, and no failure in it may change the answer.
    const request = { send, url, signal: AbortSignal.timeout(END_SESSION_DEADLINE_MS) }
    void endCheckSession(request, sessionId, protocolVersion).catch(() => undefined)
  }
  return { status: response.status, mcp, challenge }
}

// The initialize answer is small; a body past this, or no answer, isn't one.
const INITIALIZE_BYTES = 64 * 1024
const InitializeResponse = lazyZodSchema(() =>
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.literal(1),
    result: z.unknown()
  })
)

/** The JSON-RPC answer to our `initialize`, carrying a complete MCP initialize result. */
const parseInitializeResult = async (text: string): Promise<InitializeResult | null> => {
  try {
    const response = InitializeResponse.safeParse(JSON.parse(text))
    if (!response.success) {
      return null
    }
    const { InitializeResultSchema } = await import('@modelcontextprotocol/sdk/types.js')
    const parsed = InitializeResultSchema.safeParse(response.data.result)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * The MCP `initialize` result from a JSON or SSE response, stopping at the first matching SSE
 * event because an event stream may stay open.
 */
async function readInitializeResult(response: Response): Promise<InitializeResult | null> {
  const type = response.headers.get('content-type') ?? ''
  const sse = /^text\/event-stream/i.test(type)
  if (!sse && !/^application\/json/i.test(type)) {
    return null
  }
  const reader = response.body?.getReader()
  if (!reader) {
    return null
  }
  const decoder = new TextDecoder()
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (value) {
        text += decoder.decode(value, { stream: true })
      }
      if (text.length > INITIALIZE_BYTES) {
        return null
      }
      if (sse) {
        // Each event's data lines joined (the SSE spec); a later event may be the answer.
        const events = text.replace(/\r\n?/g, '\n').split('\n\n')
        const complete = done ? events : events.slice(0, -1)
        for (const event of complete) {
          const data = event
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n')
          if (data) {
            const result = await parseInitializeResult(data)
            if (result) {
              return result
            }
          }
        }
      }
      if (done) {
        return sse ? null : await parseInitializeResult(text)
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

async function answersInitialize(response: Response): Promise<boolean> {
  return (await readInitializeResult(response)) !== null
}

export type McpServerIconCandidate = {
  src: string
  mimeType?: string
  sizes?: string[]
  theme?: 'light' | 'dark'
}

/**
 * Reads `serverInfo.icons` from a single authenticated MCP `initialize` call and closes any
 * non-shared check session opened for it. Uses `options.fetch` (`secureOAuthFetch`) so bearer
 * tokens never follow cross-origin redirects.
 */
export async function fetchMcpInitializeIcons(
  url: string,
  accessToken: string,
  options: {
    fetch: OAuthFetch
    signal: AbortSignal
    onCleanup?: (cleanup: Promise<void>) => void
  }
): Promise<McpServerIconCandidate[]> {
  const protocolVersion = await latestProtocolVersion()
  const authorization = `Bearer ${accessToken}`
  const response = await initialize(
    { send: options.fetch, url, signal: options.signal, authorization },
    protocolVersion
  )
  const ok = response.status >= 200 && response.status < 300
  const result = ok ? await readInitializeResult(response).catch(() => null) : null
  await response.body?.cancel().catch(() => undefined)
  const sessionId = response.headers.get('mcp-session-id')
  if (ok && sessionId) {
    // Cleanup runs out-of-band with its own deadline so a stalled second probe never eats the icon budget.
    const request: SessionRequest = {
      send: options.fetch,
      url,
      signal: AbortSignal.timeout(END_SESSION_DEADLINE_MS),
      authorization
    }
    const cleanup = endAuthenticatedCheckSession(request, sessionId, protocolVersion).catch(
      () => undefined
    )
    options.onCleanup?.(cleanup)
  }
  return result?.serverInfo.icons ?? []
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
  } catch (error) {
    if (error instanceof OAuthFetchRefused && error.code === 'private-endpoint') {
      return { kind: 'unavailable', privateOrigin: error.origin }
    }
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
  } catch (error) {
    // Only a clear answer (a 404 or another refusal below 500) means "no metadata".
    if (status === null || transient(status)) {
      throw error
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
  const metadata = await issuerMetadata(issuer, fetchFn)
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
