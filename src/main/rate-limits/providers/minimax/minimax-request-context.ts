import type { Session } from 'electron'
import type { MiniMaxEndpoint } from '#shared/settings/global-settings-types'
import { getMainHttpClient, requirePartitionSession } from '../../../network/http-client'
import { getRateLimitHttpClient } from '../../rate-limit-http-client'

const MINIMAX_LEGACY_USAGE_PATH = '/v1/api/openplatform/coding_plan/remains'
const MINIMAX_TOKEN_PLAN_USAGE_PATH = '/backend/account/token_plan/remains_percent'
const MINIMAX_OVERSEAS_BASE = 'https://platform.minimax.io'
const MINIMAX_CN_BASE = 'https://www.minimax.cn'
const MINIMAX_CN_CONSOLE_ORIGIN = 'https://platform.minimax.cn'
const MINIMAX_CN_LEGACY_BASE = 'https://www.minimaxi.com'
const MINIMAX_CN_LEGACY_CONSOLE_ORIGIN = 'https://platform.minimaxi.com'

export function getMiniMaxEndpointUrl(endpoint: MiniMaxEndpoint): string {
  if (endpoint === 'cn') {
    return `${MINIMAX_CN_LEGACY_BASE}${MINIMAX_LEGACY_USAGE_PATH}`
  }
  return `${MINIMAX_OVERSEAS_BASE}${MINIMAX_LEGACY_USAGE_PATH}`
}

// The minimax.cn console backend authenticates cookies only; API keys stay on getMiniMaxEndpointUrl.
export function getMiniMaxCookieEndpointUrls(endpoint: MiniMaxEndpoint): string[] {
  if (endpoint === 'cn') {
    return [`${MINIMAX_CN_BASE}${MINIMAX_TOKEN_PLAN_USAGE_PATH}`, getMiniMaxEndpointUrl('cn')]
  }
  return [getMiniMaxEndpointUrl('overseas')]
}

// Keep cookie jar origin and Referer aligned with the target host, including CN legacy fallback.
function getMiniMaxOrigin(endpointUrl: string): string {
  return new URL(endpointUrl).origin
}

const MINIMAX_CONSOLE_ORIGIN_BY_API_ORIGIN = new Map([
  [MINIMAX_CN_BASE, MINIMAX_CN_CONSOLE_ORIGIN],
  [MINIMAX_CN_LEGACY_BASE, MINIMAX_CN_LEGACY_CONSOLE_ORIGIN]
])

function getMiniMaxReferer(endpointUrl: string): string {
  const origin = getMiniMaxOrigin(endpointUrl)
  return `${MINIMAX_CONSOLE_ORIGIN_BY_API_ORIGIN.get(origin) ?? origin}/console/usage`
}

const MINIMAX_SESSION_PARTITION = 'orca-minimax-rate-limit-fetch'
const SENSITIVE_COOKIE_NAMES = new Set([
  '_token',
  '_twpid',
  '_abck',
  'ak_bmsc',
  'bm_mi',
  'bm_sv',
  'bm_sz',
  'minimax_group_id_v2'
])
const COOKIE_NAME_TOKEN_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

const MINIMAX_API_KEY_TIMEOUT_MS = 10_000

export type MiniMaxFetchTransport = 'session-cookie-jar' | 'manual-cookie-header' | 'api-key'

export type MiniMaxFetchResponse = {
  response: Response
  requestHeaderNames: string[]
  cookieNames: string[]
  transport: MiniMaxFetchTransport
}

// MiniMax cookie usage rejects non-browser clients; retain a platform-appropriate browser UA.
function getMiniMaxBrowserUserAgent(): string {
  if (process.platform === 'win32') {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0'
  }
  if (process.platform === 'darwin') {
    return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:152.0) Gecko/20100101 Firefox/152.0'
  }
  return 'Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0'
}

function parseCookiePairs(cookie: string): { name: string; value: string }[] {
  const headerPairs = cookie
    .split(';')
    .map((part) => part.trim())
    .map((part) => {
      const normalizedPart = part.replace(/^Cookie:\s*/i, '')
      const eq = normalizedPart.indexOf('=')
      if (eq === -1) {
        return null
      }
      return {
        name: normalizedPart.slice(0, eq).trim(),
        value: normalizedPart.slice(eq + 1).trim()
      }
    })
    .filter((pair): pair is { name: string; value: string } =>
      Boolean(pair?.value && COOKIE_NAME_TOKEN_PATTERN.test(pair.name))
    )
  // Accept Chromium storage-export name:"value" pairs as well as HTTP Cookie syntax.
  const quotedCookiePairPattern = /(?:^|[;\s])([A-Za-z0-9_.-]+)\s*:\s*["']([^"']+)["']/g
  const quotedPairs = [...cookie.matchAll(quotedCookiePairPattern)]
    .map((match) => {
      const [, name = '', value = ''] = match
      return { name: name.trim(), value: value.trim() }
    })
    .filter((pair) => pair.name && pair.value)
  return [...headerPairs, ...quotedPairs]
}

export function extractMiniMaxCookieValue(cookie: string, name: string): string | null {
  return parseCookiePairs(cookie).find((pair) => pair.name === name)?.value ?? null
}

export function normalizeMiniMaxCookieHeader(cookie: string): string {
  return parseCookiePairs(cookie)
    .map((pair) => `${pair.name}=${pair.value}`)
    .join('; ')
}

export function getUniqueMiniMaxCookieNames(cookie: string): string[] {
  return [...new Set(parseCookiePairs(cookie).map((pair) => pair.name))]
}

export function redactMiniMaxSecret(value: string): string {
  let redacted = value.replace(/Cookie:\s*[^\n\r]+/gi, 'Cookie: [REDACTED]')
  for (const name of SENSITIVE_COOKIE_NAMES) {
    redacted = redacted
      .replace(new RegExp(`${name}=([^;\\s]+)`, 'g'), `${name}=[REDACTED]`)
      // Match parseCookiePairs' `\s*:\s*` tolerance so `name : "secret"` is redacted too.
      .replace(new RegExp(`${name}\\s*:\\s*["'][^"']+["']`, 'g'), `${name}:[REDACTED]`)
  }
  return redacted
}

export function makeMiniMaxRequestHeaders(
  groupId: string | null,
  endpointUrl: string
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: getMiniMaxReferer(endpointUrl),
    'User-Agent': getMiniMaxBrowserUserAgent()
  }
  if (groupId) {
    headers['X-Group-Id'] = groupId
  }
  return headers
}

async function clearMiniMaxSessionCookieJarForSession(
  miniMaxSession: Session,
  origin: string
): Promise<void> {
  await miniMaxSession.clearStorageData({ origin, storages: ['cookies'] })
}

export async function clearMiniMaxSessionCookieJar(options?: { direct?: boolean }): Promise<void> {
  const client = getRateLimitHttpClient()
  if (!options?.direct && client.clearMiniMaxSessionCookieJar) {
    await client.clearMiniMaxSessionCookieJar()
    return
  }
  // Clear all known hosts so endpoint switches cannot reuse stale cookies.
  const miniMaxSession = (options?.direct ? getMainHttpClient() : client).partitionSession?.(
    MINIMAX_SESSION_PARTITION
  )
  if (!miniMaxSession) {
    return
  }
  await Promise.all([
    clearMiniMaxSessionCookieJarForSession(miniMaxSession, MINIMAX_OVERSEAS_BASE),
    clearMiniMaxSessionCookieJarForSession(miniMaxSession, MINIMAX_CN_BASE),
    clearMiniMaxSessionCookieJarForSession(miniMaxSession, MINIMAX_CN_LEGACY_BASE)
  ])
}

export async function fetchMiniMaxWithSessionCookieJar(args: {
  cookie: string
  endpoint: string
  groupId: string | null
  signal: AbortSignal
  direct?: boolean
}): Promise<MiniMaxFetchResponse> {
  const relayed = args.direct ? undefined : getRateLimitHttpClient().fetchMiniMaxWithCookie
  if (relayed) {
    const headers = makeMiniMaxRequestHeaders(args.groupId, args.endpoint)
    return {
      response: await relayed({ mode: 'session-cookie-jar', ...args }),
      requestHeaderNames: Object.keys(headers),
      cookieNames: getUniqueMiniMaxCookieNames(args.cookie),
      transport: 'session-cookie-jar'
    }
  }
  const miniMaxSession = requirePartitionSession(MINIMAX_SESSION_PARTITION, 'MiniMax')
  const cookiePairs = parseCookiePairs(args.cookie)
  const origin = getMiniMaxOrigin(args.endpoint)
  try {
    await clearMiniMaxSessionCookieJarForSession(miniMaxSession, origin)
    await Promise.all(
      cookiePairs.map((pair) =>
        miniMaxSession.cookies.set({
          url: origin,
          name: pair.name,
          value: pair.value,
          secure: true,
          path: '/'
        })
      )
    )
    const headers = makeMiniMaxRequestHeaders(args.groupId, args.endpoint)
    return {
      response: await miniMaxSession.fetch(args.endpoint, {
        method: 'GET',
        headers,
        signal: args.signal
      }),
      requestHeaderNames: Object.keys(headers),
      cookieNames: getUniqueMiniMaxCookieNames(args.cookie),
      transport: 'session-cookie-jar'
    }
  } finally {
    await clearMiniMaxSessionCookieJarForSession(miniMaxSession, origin).catch((error: unknown) => {
      console.warn('[minimax] failed to clear session cookie jar after fetch', error)
    })
  }
}

export async function fetchMiniMaxWithManualCookieHeader(args: {
  cookie: string
  endpoint: string
  groupId: string | null
  signal: AbortSignal
  direct?: boolean
}): Promise<MiniMaxFetchResponse> {
  const relayed = args.direct ? undefined : getRateLimitHttpClient().fetchMiniMaxWithCookie
  if (relayed) {
    const headers = {
      ...makeMiniMaxRequestHeaders(args.groupId, args.endpoint),
      Cookie: normalizeMiniMaxCookieHeader(args.cookie)
    }
    return {
      response: await relayed({ mode: 'manual-cookie-header', ...args }),
      requestHeaderNames: Object.keys(headers),
      cookieNames: getUniqueMiniMaxCookieNames(args.cookie),
      transport: 'manual-cookie-header'
    }
  }
  const miniMaxSession = requirePartitionSession(MINIMAX_SESSION_PARTITION, 'MiniMax')
  const origin = getMiniMaxOrigin(args.endpoint)
  try {
    await clearMiniMaxSessionCookieJarForSession(miniMaxSession, origin)
    const headers = {
      ...makeMiniMaxRequestHeaders(args.groupId, args.endpoint),
      Cookie: normalizeMiniMaxCookieHeader(args.cookie)
    }
    return {
      response: await miniMaxSession.fetch(args.endpoint, {
        method: 'GET',
        headers,
        signal: args.signal
      }),
      requestHeaderNames: Object.keys(headers),
      cookieNames: getUniqueMiniMaxCookieNames(args.cookie),
      transport: 'manual-cookie-header'
    }
  } finally {
    await clearMiniMaxSessionCookieJarForSession(miniMaxSession, origin).catch((error: unknown) => {
      console.warn('[minimax] failed to clear session cookie jar after fetch', error)
    })
  }
}

export async function fetchMiniMaxWithApiKey(args: {
  apiKey: string
  endpoint: string
  signal: AbortSignal
}): Promise<MiniMaxFetchResponse> {
  // Use Electron's URL stack for bearer and cookie requests; Node TLS differs on CN routes.
  const headers: Record<string, string> = {
    Authorization: `Bearer ${args.apiKey}`,
    Accept: 'application/json'
  }
  const response = await getRateLimitHttpClient().fetch(args.endpoint, {
    method: 'GET',
    headers,
    signal: args.signal
  })
  return {
    response,
    requestHeaderNames: Object.keys(headers),
    cookieNames: [],
    transport: 'api-key'
  }
}

export { MINIMAX_API_KEY_TIMEOUT_MS }

export function logMiniMaxFetchFailure(details: {
  transport: MiniMaxFetchTransport
  responseStatus?: number
  statusCode?: unknown
  statusMsg?: unknown
  cookieNames: string[]
  requestHeaderNames: string[]
}): void {
  console.warn('[minimax] usage fetch failed', {
    transport: details.transport,
    responseStatus: details.responseStatus,
    baseRespStatusCode: details.statusCode,
    baseRespStatusMsg:
      typeof details.statusMsg === 'string'
        ? redactMiniMaxSecret(details.statusMsg)
        : details.statusMsg,
    cookieNames: details.cookieNames,
    requestHeaderNames: details.requestHeaderNames
  })
}
