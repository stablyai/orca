import type { CredentialGatewayCredential } from './credential-gateway-credentials'

/** The agents whose model traffic the credential gateway carries, each to its provider. */
export type CredentialGatewayAgent = 'claude' | 'codex'

export type CredentialGatewayRoute = {
  agent: CredentialGatewayAgent
  /** Path prefix on the credential gateway, as a host's agent is configured with it. */
  prefix: string
  upstreamHost: string
  /** Path prefix on the provider the rest of the request path is appended to. */
  upstreamBase: string
  /** The only calls carried, as `METHOD /path` after the prefix; anything else is refused unread. */
  allowed: readonly string[]
}

/** Claude: `ANTHROPIC_BASE_URL=<gateway>/anthropic`. Codex: model provider and `chatgpt_base_url`
 *  at `<gateway>/chatgpt` (its ChatGPT login talks to chatgpt.com/backend-api). */
export const CREDENTIAL_GATEWAY_ROUTES: readonly CredentialGatewayRoute[] = [
  {
    agent: 'claude',
    prefix: '/anthropic',
    upstreamHost: 'api.anthropic.com',
    upstreamBase: '',
    allowed: ['POST /v1/messages', 'POST /v1/messages/count_tokens', 'GET /v1/models']
  },
  {
    agent: 'codex',
    prefix: '/chatgpt',
    upstreamHost: 'chatgpt.com',
    upstreamBase: '/backend-api',
    allowed: ['POST /codex/responses', 'GET /codex/models']
  }
]

/** A path with nothing that could step outside its route: no dot segments, encodings or doubles. */
function isPlainPath(path: string): boolean {
  return (
    path.startsWith('/') &&
    !/[\\%]|\/\/|(^|\/)\.{1,2}(\/|$)/.test(path) &&
    /^[A-Za-z0-9/_.-]*$/.test(path)
  )
}

/** The route a request takes; null for any path or method its route does not carry. */
export function matchCredentialGatewayRoute(
  method: string,
  url: string
): CredentialGatewayRoute | null {
  const path = url.split('?')[0]
  if (!isPlainPath(path)) {
    return null
  }
  const route = CREDENTIAL_GATEWAY_ROUTES.find((candidate) =>
    path.startsWith(`${candidate.prefix}/`)
  )
  const call = route ? `${method.toUpperCase()} ${path.slice(route.prefix.length)}` : ''
  return route?.allowed.includes(call) ? route : null
}

export function upstreamPath(route: CredentialGatewayRoute, path: string): string {
  return route.upstreamBase + path.slice(route.prefix.length)
}

// Never forwarded: hop-by-hop headers, the host's own credentials, and its gateway token.
const DROPPED_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'authorization',
  'x-api-key',
  'chatgpt-account-id',
  'cookie',
  // Responses are inspected for usage, so they come back unencoded.
  'accept-encoding'
])

const CLAUDE_OAUTH_BETA = 'oauth-2025-04-20'

/** The headers sent upstream: the host's request minus its own auth, plus this account's login. */
export function upstreamHeaders(
  route: CredentialGatewayRoute,
  incoming: Readonly<Record<string, string | string[] | undefined>>,
  credential: CredentialGatewayCredential
): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    const key = name.toLowerCase()
    if (value === undefined || DROPPED_HEADERS.has(key)) {
      continue
    }
    headers[key] = Array.isArray(value) ? value.join(', ') : value
  }
  headers.host = route.upstreamHost
  headers.authorization = `Bearer ${credential.accessToken}`
  if (route.agent === 'claude') {
    const betas = (headers['anthropic-beta'] ?? '')
      .split(',')
      .map((beta) => beta.trim())
      .filter(Boolean)
    headers['anthropic-beta'] = [...new Set([...betas, CLAUDE_OAUTH_BETA])].join(',')
  } else if (credential.providerAccountId) {
    headers['chatgpt-account-id'] = credential.providerAccountId
  }
  return headers
}

// Hop-by-hop and identity headers the provider sends that never reach the host.
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'transfer-encoding',
  'upgrade',
  'trailer',
  'set-cookie'
])

export function downstreamHeaders(
  incoming: Readonly<Record<string, string | string[] | undefined>>
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (value !== undefined && !DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) {
      headers[name] = value
    }
  }
  return headers
}
