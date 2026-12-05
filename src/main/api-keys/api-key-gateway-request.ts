/**
 * How the gateway turns a program's request into the request main sends, free of I/O so each step can
 * be tested: read `/<token>/<host>/<path>`, drop whatever sits in the key's own header or query
 * parameter (the placeholder, or anything else) so only main fills it, and drop hop-by-hop headers.
 */
import type { ApiKeyAttach } from '../../shared/api-keys/api-keys-types'
import type { ApiKeyCallFailureStatus } from '../../shared/api-keys/api-key-call-types'
import { isReservedApiKeyHeader } from '../../shared/api-keys/api-key-validation'
import { API_KEY_GRANT_TOKEN } from './api-key-grants'

export type ApiKeyGatewayTarget = { token: string; host: string; pathAndQuery: string }

const HOST_SEGMENT = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/

/** `/<token>/<host>[/<path>][?<query>]`, as the program sent it; null for any other target. */
export function parseApiKeyGatewayPath(target: string): ApiKeyGatewayTarget | null {
  if (!target.startsWith('/')) {
    return null
  }
  const queryAt = target.indexOf('?')
  const path = queryAt === -1 ? target : target.slice(0, queryAt)
  const query = queryAt === -1 ? '' : target.slice(queryAt)
  const [, token = '', rawHost = '', ...rest] = path.split('/')
  const host = rawHost.toLowerCase()
  if (!API_KEY_GRANT_TOKEN.test(token) || !HOST_SEGMENT.test(host)) {
    return null
  }
  return { token, host, pathAndQuery: `/${rest.join('/')}${query}` }
}

/**
 * The URL main sends to, with the key's query parameter removed whatever the program put there.
 * https always; plain http only to loopback in e2e builds, as `orca http --key` allows it.
 */
export function apiKeyGatewayUpstreamUrl(
  target: Pick<ApiKeyGatewayTarget, 'host' | 'pathAndQuery'>,
  attach: ApiKeyAttach,
  allowLoopbackHttp: boolean
): string | null {
  const loopback = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(target.host)
  const scheme = allowLoopbackHttp && loopback ? 'http' : 'https'
  let url: URL
  try {
    url = new URL(`${scheme}://${target.host}${target.pathAndQuery}`)
  } catch {
    return null
  }
  // A path that reparses onto another host never goes out.
  if (url.host !== target.host || url.username || url.password) {
    return null
  }
  if (attach.kind === 'query' && url.searchParams.has(attach.param)) {
    url.searchParams.delete(attach.param)
  }
  return url.href
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])
// Main's fetch picks its own encoding and length, and answers the program decoded.
const SET_BY_MAIN = new Set(['host', 'content-length', 'accept-encoding', 'expect'])

/** The program's headers as `Name: value` lines, without the key's header and what main sets. */
export function apiKeyGatewayHeaderLines(
  rawHeaders: readonly string[],
  attach: ApiKeyAttach
): string[] {
  const named = new Set<string>()
  for (let at = 0; at + 1 < rawHeaders.length; at += 2) {
    if (rawHeaders[at].toLowerCase() === 'connection') {
      for (const token of rawHeaders[at + 1].split(',')) {
        named.add(token.trim().toLowerCase())
      }
    }
  }
  const slot = attach.kind === 'header' ? attach.header.toLowerCase() : null
  const lines: string[] = []
  for (let at = 0; at + 1 < rawHeaders.length; at += 2) {
    const name = rawHeaders[at]
    const lower = name.toLowerCase()
    if (
      lower === slot ||
      HOP_BY_HOP.has(lower) ||
      SET_BY_MAIN.has(lower) ||
      named.has(lower) ||
      isReservedApiKeyHeader(lower)
    ) {
      continue
    }
    lines.push(`${name}: ${rawHeaders[at + 1]}`)
  }
  return lines
}

const NOT_PASSED_BACK = new Set([...HOP_BY_HOP, 'content-encoding', 'content-length'])

/** The API's answer headers as the program gets them: the body is already decoded and re-measured. */
export function apiKeyGatewayResponseHeaders(
  headers: Readonly<Record<string, string>>
): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !NOT_PASSED_BACK.has(name)))
}

/** The HTTP status a refusal reaches the program with. */
export function apiKeyGatewayRefusalStatus(status: ApiKeyCallFailureStatus): number {
  switch (status) {
    case 'denied':
    case 'host_not_allowed':
    case 'env_not_allowed':
      return 403
    case 'method_not_allowed':
      return 405
    case 'daily_limit_reached':
      return 429
    case 'no_key':
      return 404
    case 'invalid_request':
      return 400
    case 'too_large':
      return 413
    case 'timeout':
      return 504
    case 'failed':
      return 502
  }
}
