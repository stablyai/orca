import { ensureElectronProxyFromEnvironment } from '../network/proxy-settings'
import { getMainHttpClient } from '../network/http-client'
import { withSpan } from '../observability/tracer'
import type { JiraAuthType, JiraSite } from '#shared/jira/jira-types'
import { isJiraGatewayBaseUrl } from './gateway-base-url'
import { isAuthError, JiraApiError, toJiraApiError } from './jira-api-error'
import { recordAccessVerdict } from './site-credential-store'

export { JiraApiError } from './jira-api-error'
import {
  readFetchResponseBytesWithinLimit,
  readFetchResponseJsonWithinLimit
} from '#shared/network/fetch-response-body'
import { errorMessage } from '#shared/errors/error-message'

// Electron's Chrome UA triggers Atlassian XSRF rejection on token-authenticated writes; no-check does not bypass it.
const JIRA_API_USER_AGENT = 'Orca'

export type JiraClientForSite = {
  site: JiraSite
  authorization: string
}

// Server/DC needs REST v2; Cloud uses v3.
export function apiBasePath(site: JiraSite): string {
  return site.authType === 'server' ? '/rest/api/2' : '/rest/api/3'
}

export function apiBaseUrl(site: JiraSite): string {
  if (site.authType !== 'server' && site.apiBaseUrl !== undefined) {
    if (!isJiraGatewayBaseUrl(site.apiBaseUrl)) {
      throw new JiraApiError('Invalid Jira gateway URL. Reconnect this Jira site.')
    }
    return site.apiBaseUrl
  }
  return site.siteUrl
}

export function authHeader(email: string, apiToken: string, _authType?: JiraAuthType): string {
  // Server/DC uses Bearer for username-free PATs, Basic for username/password pairs.
  if (!email) {
    return `Bearer ${apiToken}`
  }
  return `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`
}

function describeErrorCause(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('cause' in error)) {
    return undefined
  }
  const cause = (error as { cause?: unknown }).cause
  if (cause instanceof Error) {
    return `${cause.name}: ${cause.message}`
  }
  return cause === undefined ? undefined : String(cause)
}

// Node fetch sends `Accept-Language: *`, which Jira Cloud can answer in any language for accounts without a saved locale.
function withJiraAcceptLanguage(init: RequestInit, usesNodeFetch: boolean): RequestInit {
  const language = process.env.ORCA_JIRA_ACCEPT_LANGUAGE?.trim() || (usesNodeFetch ? 'en' : '')
  const headers = new Headers(init.headers)
  if (!language || headers.has('Accept-Language')) {
    return init
  }
  headers.set('Accept-Language', language)
  return { ...init, headers }
}

export type JiraFetchTransport = (
  url: string,
  init: RequestInit,
  maxBytes?: number
) => Promise<Response>
let fetchTransport: JiraFetchTransport | null = null

/** The desktop backend sends Jira HTTP through main's Chromium session instead of its own Node fetch. */
export function setJiraFetchTransport(transport: JiraFetchTransport | null): void {
  fetchTransport = transport
}

export async function jiraFetch(
  url: string,
  init: RequestInit,
  maxBytes?: number
): Promise<Response> {
  return withSpan(
    'jira.request',
    async (span) => {
      span.setAttribute('jira.siteUrl', new URL(url).origin)
      try {
        if (fetchTransport) {
          return await fetchTransport(url, withJiraAcceptLanguage(init, false), maxBytes)
        }
        const httpClient = getMainHttpClient()
        const proxySession = httpClient.proxySession()
        await ensureElectronProxyFromEnvironment({
          ...(proxySession ? { proxySession } : {}),
          probeUrl: url
        }).catch((error) => {
          span.addEvent('jira.proxySetupFailed', {
            errorName: error instanceof Error ? error.name : typeof error,
            errorMessage: errorMessage(error)
          })
        })
        // Desktop Chromium follows proxy/session state and VPN changes; headless hosts supply Node fetch.
        return await httpClient.fetch(url, withJiraAcceptLanguage(init, proxySession === null))
      } catch (error) {
        span.setAttribute(
          'jira.transportErrorName',
          error instanceof Error ? error.name : typeof error
        )
        span.setAttribute('jira.transportErrorMessage', errorMessage(error))
        const cause = describeErrorCause(error)
        if (cause) {
          span.setAttribute('jira.transportErrorCause', cause)
        }
        throw error
      }
    },
    { kind: 'client' }
  )
}

export async function requestWithCredentials(
  siteUrl: string,
  email: string,
  apiToken: string,
  path: string,
  init?: RequestInit,
  authType?: JiraAuthType
): Promise<unknown> {
  const headers = new Headers(init?.headers)
  headers.set('Accept', 'application/json')
  headers.set('Content-Type', 'application/json')
  headers.set('User-Agent', JIRA_API_USER_AGENT)
  headers.set('Authorization', authHeader(email, apiToken, authType))
  const response = await jiraFetch(`${siteUrl}${path}`, {
    ...init,
    headers,
    ...(isJiraGatewayBaseUrl(siteUrl) ? { redirect: 'error' as const } : {})
  })
  if (!response.ok) {
    throw await toJiraApiError(response, `${siteUrl}${path}`)
  }
  if (response.status === 204) {
    return null
  }
  return response.json()
}

// One refused request does not prove the token is dead, so a refusal is only noted, never deletes it.
async function noteAccessVerdict(client: JiraClientForSite, accepted: boolean): Promise<void> {
  const { id, email, authType } = client.site
  await recordAccessVerdict(
    id,
    (token) => authHeader(email, token, authType) === client.authorization,
    accepted
  )
}

export async function jiraRequest<T>(
  client: JiraClientForSite,
  path: string,
  init?: RequestInit,
  maxResponseBytes?: number
): Promise<T> {
  const headers = new Headers(init?.headers)
  headers.set('Accept', 'application/json')
  headers.set('Content-Type', 'application/json')
  headers.set('User-Agent', JIRA_API_USER_AGENT)
  headers.set('Authorization', client.authorization)
  const url = `${apiBaseUrl(client.site)}${path}`
  const response = await jiraFetch(url, {
    ...init,
    headers,
    ...(isJiraGatewayBaseUrl(apiBaseUrl(client.site)) ? { redirect: 'error' as const } : {})
  })
  if (!response.ok) {
    const error = await toJiraApiError(response, url, maxResponseBytes)
    // An aborted read may have lost the body that tells a scope mismatch apart.
    if (isAuthError(error) && !init?.signal?.aborted) {
      await noteAccessVerdict(client, false)
    }
    throw error
  }
  const body =
    response.status === 204
      ? (null as T)
      : maxResponseBytes !== undefined
        ? await readFetchResponseJsonWithinLimit<T>(response, maxResponseBytes)
        : ((await response.json()) as T)
  // Jira Cloud can answer a rejected login as an anonymous 200.
  if (response.headers.get('X-Seraph-LoginReason') !== 'AUTHENTICATED_FAILED') {
    await noteAccessVerdict(client, true)
  }
  return body
}

function resolveBinaryRequestUrl(site: JiraSite, pathOrUrl: string): URL {
  const siteUrl = new URL(site.siteUrl)
  const baseUrl = apiBaseUrl(site)
  const requestUrl = /^https?:\/\//i.test(pathOrUrl)
    ? new URL(pathOrUrl)
    : new URL(`${site.siteUrl}${pathOrUrl}`)
  if (!requestUrl.username && !requestUrl.password) {
    if (baseUrl !== site.siteUrl && requestUrl.href.startsWith(`${baseUrl}/`)) {
      return requestUrl
    }
    if (requestUrl.origin === siteUrl.origin) {
      if (baseUrl === site.siteUrl) {
        return requestUrl
      }
      if (requestUrl.pathname.startsWith('/rest/')) {
        return new URL(`${baseUrl}${requestUrl.pathname}${requestUrl.search}`)
      }
      throw new JiraApiError('Scoped Jira attachments require a REST content URL.', null)
    }
  }
  // The gateway origin is shared by every tenant, so its full cloud-ID prefix must match.
  throw new JiraApiError('Jira attachment URL must use the configured site origin.', null)
}

export async function jiraRequestBinary(
  client: JiraClientForSite,
  pathOrUrl: string,
  options: { maxBytes?: number; signal?: AbortSignal } = {}
): Promise<{ data: ArrayBuffer; contentType: string }> {
  const requestUrl = resolveBinaryRequestUrl(client.site, pathOrUrl)
  const headers = new Headers()
  // Binary attachments must not inherit JSON content negotiation.
  headers.set('Accept', '*/*')
  headers.set('User-Agent', JIRA_API_USER_AGENT)
  headers.set('Authorization', client.authorization)
  const controller = new AbortController()
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal
  try {
    const maxBytes = options.maxBytes ?? 2 * 1024 * 1024
    const response = await jiraFetch(
      requestUrl.toString(),
      {
        headers,
        signal,
        ...(isJiraGatewayBaseUrl(apiBaseUrl(client.site)) ? { redirect: 'error' as const } : {})
      },
      maxBytes
    )
    if (!response.ok) {
      throw await toJiraApiError(response, requestUrl.toString())
    }
    const contentType = response.headers.get('content-type') || 'application/octet-stream'
    const bytes = await readFetchResponseBytesWithinLimit(response, maxBytes)
    return {
      data: Uint8Array.from(bytes).buffer,
      contentType
    }
  } finally {
    // Cancelling the web body alone can leave Chromium's native request unfinished.
    controller.abort()
  }
}
