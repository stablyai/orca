import type { Session } from 'electron'
import { getMainHttpClient, requirePartitionSession } from '../../../network/http-client'

/** A dedicated partition keeps the MiMo console cookie out of the app's shared session. */
export const XIAOMI_MIMO_SESSION_PARTITION = 'orca-xiaomi-mimo-rate-limit-fetch'
export const XIAOMI_MIMO_ORIGIN = 'https://mimo.mi.com'
export const XIAOMI_MIMO_CONSOLE_URL = `${XIAOMI_MIMO_ORIGIN}/platform/`

const COOKIE_NAME_TOKEN_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
// Log redaction covers the usual console cookie names without assuming this build's exact set.
const SENSITIVE_COOKIE_NAME_PATTERN =
  /(token|session|auth|uid|userid|passport|credential|secret|password|key)/i

export type XiaomiMimoFetchTransport = 'session-cookie-jar' | 'manual-cookie-header'

export type XiaomiMimoFetchResponse = {
  response: Response
  requestHeaderNames: string[]
  cookieNames: string[]
  transport: XiaomiMimoFetchTransport
}

/** The console rejects non-browser clients; keep a platform-appropriate browser UA. */
function getXiaomiMimoBrowserUserAgent(): string {
  if (process.platform === 'win32') {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0'
  }
  if (process.platform === 'darwin') {
    return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:152.0) Gecko/20100101 Firefox/152.0'
  }
  return 'Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0'
}

export function parseXiaomiMimoCookiePairs(cookie: string): { name: string; value: string }[] {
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

export function normalizeXiaomiMimoCookieHeader(cookie: string): string {
  return parseXiaomiMimoCookiePairs(cookie)
    .map((pair) => `${pair.name}=${pair.value}`)
    .join('; ')
}

export function getUniqueXiaomiMimoCookieNames(cookie: string): string[] {
  return [...new Set(parseXiaomiMimoCookiePairs(cookie).map((pair) => pair.name))]
}

/** Never let a cookie value reach a log line. */
export function redactXiaomiMimoSecret(value: string): string {
  let redacted = value.replace(/Cookie:\s*[^\n\r]+/gi, 'Cookie: [REDACTED]')
  for (const pair of parseXiaomiMimoCookiePairs(value)) {
    if (SENSITIVE_COOKIE_NAME_PATTERN.test(pair.name)) {
      redacted = redacted.replace(
        new RegExp(`${pair.name}=([^;\\s]+)`, 'g'),
        `${pair.name}=[REDACTED]`
      )
    }
  }
  return redacted
}

export function makeXiaomiMimoRequestHeaders(): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: XIAOMI_MIMO_CONSOLE_URL,
    Origin: XIAOMI_MIMO_ORIGIN,
    'User-Agent': getXiaomiMimoBrowserUserAgent()
  }
}

async function clearXiaomiMimoCookieJarForSession(
  xiaomiMimoSession: Session,
  origin: string
): Promise<void> {
  await xiaomiMimoSession.clearStorageData({ origin, storages: ['cookies'] })
}

export async function clearXiaomiMimoSessionCookieJar(): Promise<void> {
  const xiaomiMimoSession = getMainHttpClient().partitionSession?.(XIAOMI_MIMO_SESSION_PARTITION)
  if (!xiaomiMimoSession) {
    return
  }
  await clearXiaomiMimoCookieJarForSession(xiaomiMimoSession, XIAOMI_MIMO_ORIGIN)
}

export async function fetchXiaomiMimoWithSessionCookieJar(args: {
  cookie: string
  url: string
  signal: AbortSignal
}): Promise<XiaomiMimoFetchResponse> {
  const xiaomiMimoSession = requirePartitionSession(XIAOMI_MIMO_SESSION_PARTITION, 'Xiaomi MiMo')
  const cookiePairs = parseXiaomiMimoCookiePairs(args.cookie)
  try {
    await clearXiaomiMimoCookieJarForSession(xiaomiMimoSession, XIAOMI_MIMO_ORIGIN)
    await Promise.all(
      cookiePairs.map((pair) =>
        xiaomiMimoSession.cookies.set({
          url: XIAOMI_MIMO_ORIGIN,
          name: pair.name,
          value: pair.value,
          secure: true,
          path: '/'
        })
      )
    )
    const headers = makeXiaomiMimoRequestHeaders()
    return {
      response: await xiaomiMimoSession.fetch(args.url, {
        method: 'GET',
        headers,
        signal: args.signal
      }),
      requestHeaderNames: Object.keys(headers),
      cookieNames: getUniqueXiaomiMimoCookieNames(args.cookie),
      transport: 'session-cookie-jar'
    }
  } finally {
    await clearXiaomiMimoCookieJarForSession(xiaomiMimoSession, XIAOMI_MIMO_ORIGIN).catch(
      (error: unknown) => {
        console.warn('[xiaomi-mimo] failed to clear session cookie jar after fetch', error)
      }
    )
  }
}

export async function fetchXiaomiMimoWithManualCookieHeader(args: {
  cookie: string
  url: string
  signal: AbortSignal
}): Promise<XiaomiMimoFetchResponse> {
  const xiaomiMimoSession = requirePartitionSession(XIAOMI_MIMO_SESSION_PARTITION, 'Xiaomi MiMo')
  try {
    await clearXiaomiMimoCookieJarForSession(xiaomiMimoSession, XIAOMI_MIMO_ORIGIN)
    const headers = {
      ...makeXiaomiMimoRequestHeaders(),
      Cookie: normalizeXiaomiMimoCookieHeader(args.cookie)
    }
    return {
      response: await xiaomiMimoSession.fetch(args.url, {
        method: 'GET',
        headers,
        signal: args.signal
      }),
      requestHeaderNames: Object.keys(headers),
      cookieNames: getUniqueXiaomiMimoCookieNames(args.cookie),
      transport: 'manual-cookie-header'
    }
  } finally {
    await clearXiaomiMimoCookieJarForSession(xiaomiMimoSession, XIAOMI_MIMO_ORIGIN).catch(
      (error: unknown) => {
        console.warn('[xiaomi-mimo] failed to clear session cookie jar after fetch', error)
      }
    )
  }
}

/** The cookie jar is the primary route; a manual Cookie header covers hosts that reject it. */
export async function fetchXiaomiMimoResponseWithCookie(args: {
  cookie: string
  url: string
  signal: AbortSignal
}): Promise<XiaomiMimoFetchResponse> {
  try {
    return await fetchXiaomiMimoWithSessionCookieJar(args)
  } catch (sessionFetchError) {
    if (args.signal.aborted) {
      throw sessionFetchError
    }
    const message =
      sessionFetchError instanceof Error ? sessionFetchError.message : String(sessionFetchError)
    console.warn(
      '[xiaomi-mimo] session cookie jar fetch failed; falling back to manual Cookie header',
      {
        error: redactXiaomiMimoSecret(message),
        cookieNames: getUniqueXiaomiMimoCookieNames(args.cookie),
        requestHeaderNames: Object.keys(makeXiaomiMimoRequestHeaders())
      }
    )
    return await fetchXiaomiMimoWithManualCookieHeader(args)
  }
}

export function logXiaomiMimoFetchFailure(details: {
  transport: XiaomiMimoFetchTransport
  responseStatus?: number
  payloadCode?: unknown
  payloadMessage?: unknown
  cookieNames: string[]
  requestHeaderNames: string[]
}): void {
  console.warn('[xiaomi-mimo] usage fetch failed', {
    transport: details.transport,
    responseStatus: details.responseStatus,
    payloadCode: details.payloadCode,
    payloadMessage:
      typeof details.payloadMessage === 'string'
        ? redactXiaomiMimoSecret(details.payloadMessage)
        : details.payloadMessage,
    cookieNames: details.cookieNames,
    requestHeaderNames: details.requestHeaderNames
  })
}
