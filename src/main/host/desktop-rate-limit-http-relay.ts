import {
  DesktopRateLimitHttpParamsSchema,
  type DesktopHttpFetchResult
} from '#shared/backend/desktop-http-contract'
import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { getMainHttpClient } from '../network/http-client'
import { ensureElectronProxyFromEnvironment } from '../network/proxy-settings'
import { fetchCursorDashboard } from '../rate-limits/providers/cursor/cursor-request-session'
import {
  clearMiniMaxSessionCookieJar,
  fetchMiniMaxWithManualCookieHeader,
  fetchMiniMaxWithSessionCookieJar,
  redactMiniMaxSecret
} from '../rate-limits/providers/minimax/minimax-request-context'
import {
  clearOpenCodeSessionCookies,
  createOpenCodeRequestSession
} from '../rate-limits/providers/opencode-go/opencode-go-request-session'
import { readRelayedResponse, waitForSavedProxyAppliedForRun } from './desktop-http-relay'

const CLAUDE_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'

const EXACT_PLAIN_GET_URLS = new Set([
  CLAUDE_OAUTH_USAGE_URL,
  'https://chatgpt.com/backend-api/wham/usage',
  'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits',
  'https://api.deepseek.com/user/balance',
  'https://cli-chat-proxy.grok.com/v1/billing',
  'https://cli-chat-proxy.grok.com/v1/billing?format=credits',
  'https://api.kimi.com/coding/v1/usages',
  'https://api.mistral.ai/v1/billing/budget',
  'https://opencode.ai/zen/go/v1/usage',
  'https://platform.minimax.io/v1/api/openplatform/coding_plan/remains',
  'https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains'
])

const EXACT_PLAIN_POST_URLS = new Set([
  'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume',
  'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota',
  'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
  'https://oauth2.googleapis.com/token'
])

const ZCODE_HOSTS = new Set(['api.z.ai', 'open.bigmodel.cn', 'dev.bigmodel.cn'])
const KIMI_HOSTS = new Set(['api.kimi.com', 'api.moonshot.cn', 'api.moonshot.ai'])

const MINIMAX_COOKIE_URLS = new Set([
  'https://platform.minimax.io/v1/api/openplatform/coding_plan/remains',
  'https://www.minimax.cn/backend/account/token_plan/remains_percent',
  'https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains'
])

const OPENCODE_COOKIE_URLS = new Set([
  'https://opencode.ai/console/api/orgs',
  'https://opencode.ai/console/api/go/status',
  'https://opencode.ai/console/api/billing/status'
])

function parseCleanUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.username || parsed.password || parsed.hash) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function normalizeEnvBaseUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return null
  }
  const parsed = parseCleanUrl(trimmed)
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    return null
  }
  return parsed.href.replace(/\/+$/, '')
}

function isAllowedRateLimitPlainUrl(
  rawUrl: string,
  method: 'GET' | 'POST',
  hasExplicitProxy: boolean,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const parsed = parseCleanUrl(rawUrl)
  if (!parsed) {
    return null
  }
  if (hasExplicitProxy) {
    return method === 'GET' && parsed.href === CLAUDE_OAUTH_USAGE_URL ? parsed.href : null
  }
  if (parsed.protocol === 'https:' && parsed.port === '') {
    if (method === 'POST') {
      return EXACT_PLAIN_POST_URLS.has(parsed.href) ? parsed.href : null
    }
    if (EXACT_PLAIN_GET_URLS.has(parsed.href)) {
      return parsed.href
    }
    if (
      ZCODE_HOSTS.has(parsed.hostname) &&
      ((parsed.pathname === '/api/monitor/usage/quota/limit' &&
        (parsed.search === '' || parsed.search === '?type=2')) ||
        (parsed.pathname === '/api/biz/customer/getCustomerInfo' && parsed.search === ''))
    ) {
      return parsed.href
    }
    if (
      KIMI_HOSTS.has(parsed.hostname) &&
      parsed.search === '' &&
      parsed.pathname.endsWith('/usages')
    ) {
      return parsed.href
    }
  }
  if (method === 'GET') {
    const grokBase = normalizeEnvBaseUrl(env.GROK_CLI_CHAT_PROXY_BASE_URL)
    if (
      grokBase &&
      (parsed.href === `${grokBase}/billing` ||
        parsed.href === `${grokBase}/billing?format=credits`)
    ) {
      return parsed.href
    }
    const kimiBase = normalizeEnvBaseUrl(env.KIMI_CODE_BASE_URL)
    if (kimiBase && parsed.href === `${kimiBase}/usages`) {
      return parsed.href
    }
  }
  return null
}

function isAllowedCursorCookieUrl(rawUrl: string, method: 'GET' | 'POST'): string | null {
  const parsed = parseCleanUrl(rawUrl)
  if (!parsed || parsed.protocol !== 'https:' || parsed.hostname !== 'cursor.com' || parsed.port) {
    return null
  }
  if (method === 'POST') {
    return parsed.pathname === '/api/dashboard/get-current-period-usage' && parsed.search === ''
      ? parsed.href
      : null
  }
  if (parsed.pathname === '/api/usage-summary' && parsed.search === '') {
    return parsed.href
  }
  if (parsed.pathname === '/api/usage') {
    const keys = [...parsed.searchParams.keys()]
    if (keys.length === 1 && keys[0] === 'user' && Boolean(parsed.searchParams.get('user'))) {
      return parsed.href
    }
  }
  return null
}

function hasCookieHeader(headers: readonly [string, string][]): boolean {
  return headers.some(([name]) => name.toLowerCase() === 'cookie')
}

function scrubCookieSecrets(error: unknown, secrets: readonly string[]): Error {
  const base = error instanceof Error ? error.message : 'Rate-limit request failed'
  let message = redactMiniMaxSecret(base)
  for (const secret of secrets) {
    if (!secret) {
      continue
    }
    message = message.replaceAll(secret, '[REDACTED]')
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) {
      message = message.replaceAll(encoded, '[REDACTED]')
    }
  }
  return new Error(message)
}

function extractCookieValues(rawCookie: string): string[] {
  const values: string[] = [rawCookie]
  for (const part of rawCookie.split(';')) {
    const eq = part.indexOf('=')
    if (eq !== -1) {
      const value = part.slice(eq + 1).trim()
      if (value) {
        values.push(value)
      }
    }
  }
  for (const match of rawCookie.matchAll(/(?:^|[;\s])[A-Za-z0-9_.-]+\s*:\s*["']([^"']+)["']/g)) {
    const value = match[1]?.trim()
    if (value) {
      values.push(value)
    }
  }
  return values
}

function createPartitionQueue(): <T>(signal: AbortSignal, run: () => Promise<T>) => Promise<T> {
  let locked = false
  const waiters: (() => void)[] = []
  const release = (): void => {
    const next = waiters.shift()
    if (next) {
      next()
    } else {
      locked = false
    }
  }
  const acquire = async (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) {
      throw abortSignalReason(signal)
    }
    if (!locked) {
      locked = true
      return
    }
    await new Promise<void>((resolve, reject) => {
      const grant = (): void => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = (): void => {
        const index = waiters.indexOf(grant)
        if (index !== -1) {
          waiters.splice(index, 1)
        }
        reject(abortSignalReason(signal))
      }
      waiters.push(grant)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }
  return async <T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> => {
    await acquire(signal)
    try {
      return await run()
    } finally {
      release()
    }
  }
}

const withMiniMaxPartition = createPartitionQueue()
const withOpenCodePartition = createPartitionQueue()

/** Runs a backend rate-limit request on main's Chromium session with strict destination and cookie isolation. */
export async function relayRateLimitHttpFetch(
  rawParams: unknown,
  signal: AbortSignal
): Promise<DesktopHttpFetchResult | null> {
  const parsed = DesktopRateLimitHttpParamsSchema.safeParse(rawParams)
  if (!parsed.success) {
    // Fixed error message so unparsed cookie/token payloads never cross back to backend logs.
    throw new Error('Invalid rate-limit HTTP request.')
  }
  const params = parsed.data

  if (params.kind === 'minimax-clear') {
    await withMiniMaxPartition(signal, () => clearMiniMaxSessionCookieJar({ direct: true }))
    return null
  }

  if (params.kind === 'plain') {
    if (hasCookieHeader(params.headers)) {
      throw new Error('Plain rate-limit requests cannot carry cookies.')
    }
    const url = isAllowedRateLimitPlainUrl(params.url, params.method, Boolean(params.proxy))
    if (!url) {
      throw new Error('Rate-limit request destination is not allowed.')
    }
    await waitForSavedProxyAppliedForRun(signal)
    const httpClient = getMainHttpClient()
    if (!params.proxy) {
      const proxySession = httpClient.proxySession()
      await waitForPromiseWithSignal(
        ensureElectronProxyFromEnvironment({
          ...(proxySession ? { proxySession } : {}),
          probeUrl: url
        }).catch(() => {}),
        signal
      )
    }
    const controller = new AbortController()
    try {
      const init = {
        method: params.method,
        headers: params.headers,
        body: params.body,
        redirect: params.redirect,
        credentials: 'omit' as const,
        signal: AbortSignal.any([signal, controller.signal])
      }
      const explicitProxy = params.proxy
      const response = explicitProxy
        ? await (async () => {
            if (!httpClient.fetchThroughProxy) {
              throw new Error(
                'Claude configures a proxy that this host cannot enforce for usage checks.'
              )
            }
            return httpClient.fetchThroughProxy(explicitProxy, url, init)
          })()
        : await httpClient.fetch(url, init)
      return await readRelayedResponse(response, params.maxBytes, { omitSetCookie: true })
    } finally {
      controller.abort()
    }
  }

  if (params.kind === 'minimax-cookie') {
    const parsedUrl = parseCleanUrl(params.endpoint)
    if (!parsedUrl || !MINIMAX_COOKIE_URLS.has(parsedUrl.href)) {
      throw new Error('MiniMax rate-limit request destination is not allowed.')
    }
    const endpoint = parsedUrl.href
    await waitForSavedProxyAppliedForRun(signal)
    const secrets = extractCookieValues(params.cookie)
    return withMiniMaxPartition(signal, async () => {
      const controller = new AbortController()
      try {
        const fetchSignal = AbortSignal.any([signal, controller.signal])
        const result =
          params.mode === 'session-cookie-jar'
            ? await fetchMiniMaxWithSessionCookieJar({
                cookie: params.cookie,
                endpoint,
                groupId: params.groupId,
                signal: fetchSignal,
                direct: true
              })
            : await fetchMiniMaxWithManualCookieHeader({
                cookie: params.cookie,
                endpoint,
                groupId: params.groupId,
                signal: fetchSignal,
                direct: true
              })
        return await readRelayedResponse(result.response, params.maxBytes, { omitSetCookie: true })
      } catch (error) {
        if (signal.aborted) {
          throw abortSignalReason(signal)
        }
        throw scrubCookieSecrets(error, secrets)
      } finally {
        controller.abort()
      }
    })
  }

  if (params.kind === 'opencode-cookie') {
    if (hasCookieHeader(params.headers)) {
      throw new Error('OpenCode rate-limit requests cannot carry a manual Cookie header.')
    }
    const parsedUrl = parseCleanUrl(params.url)
    if (!parsedUrl || !OPENCODE_COOKIE_URLS.has(parsedUrl.href)) {
      throw new Error('OpenCode rate-limit request destination is not allowed.')
    }
    const url = parsedUrl.href
    await waitForSavedProxyAppliedForRun(signal)
    const secrets = params.authCookies.map((cookie) => cookie.value)
    return withOpenCodePartition(signal, async () => {
      const controller = new AbortController()
      const openCodeSession = await createOpenCodeRequestSession(params.authCookies, params.proxy, {
        direct: true
      }).catch((error) => {
        if (signal.aborted) {
          throw abortSignalReason(signal)
        }
        throw scrubCookieSecrets(error, secrets)
      })
      try {
        if (signal.aborted) {
          throw abortSignalReason(signal)
        }
        const response = await openCodeSession.fetch(url, {
          method: 'GET',
          headers: params.headers,
          redirect: params.redirect,
          signal: AbortSignal.any([signal, controller.signal])
        })
        return await readRelayedResponse(response, params.maxBytes, { omitSetCookie: true })
      } catch (error) {
        if (signal.aborted) {
          throw abortSignalReason(signal)
        }
        throw scrubCookieSecrets(error, secrets)
      } finally {
        controller.abort()
        await waitForPromiseWithSignal(
          clearOpenCodeSessionCookies(openCodeSession).catch(() => {}),
          AbortSignal.timeout(2_000)
        ).catch(() => {})
      }
    })
  }

  const cursorUrl = isAllowedCursorCookieUrl(params.url, params.method)
  if (!cursorUrl) {
    throw new Error('Cursor rate-limit request destination is not allowed.')
  }
  await waitForSavedProxyAppliedForRun(signal)
  const secrets = [params.rawToken, `${params.subject}::${params.rawToken}`]
  try {
    const result = await fetchCursorDashboard(
      cursorUrl,
      { subject: params.subject, raw: params.rawToken, expiresAtMs: null },
      { method: params.method, signal, networkProxySettings: params.proxy, direct: true }
    )
    return {
      status: result.status,
      statusText: '',
      url: cursorUrl,
      redirected: false,
      headers: result.retryAfter ? [['retry-after', result.retryAfter]] : [],
      body: result.bodyText,
      bodyEncoding: 'text'
    }
  } catch (error) {
    if (signal.aborted) {
      throw abortSignalReason(signal)
    }
    throw scrubCookieSecrets(error, secrets)
  }
}
