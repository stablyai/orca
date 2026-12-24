import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { getGiteaAuthConfig, giteaAuthHeadersForBaseUrl, type GiteaAuthConfig } from './auth-config'
import { mainSessionFetch } from '../network/main-session-fetch'

const REQUEST_TIMEOUT_MS = 5000

export type GiteaRequestOptions = {
  searchParams?: Record<string, string | number>
  timeoutMs?: number
  // Why: only a single-resource fetch may read 404 as "absent". See requestJsonAtBase.
  allowNotFound?: true | 'api'
  /** Credentials the caller already read; omitted, they are read here. */
  authConfig?: GiteaAuthConfig
}

function apiUrl(
  baseUrl: string,
  path: string,
  searchParams?: GiteaRequestOptions['searchParams']
): URL {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${path}`)
  if (searchParams) {
    for (const [key, value] of Object.entries(searchParams)) {
      url.searchParams.set(key, String(value))
    }
  }
  return url
}

export async function requestJsonAtBase<T>(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions = {},
  // Creation needs transport/auth failures distinguished from confirmed absence.
  throwOnFailure = false
): Promise<T | null> {
  const config = options.authConfig ?? (await getGiteaAuthConfig())
  try {
    const response = await mainSessionFetch(apiUrl(baseUrl, path, options.searchParams), {
      headers: {
        Accept: 'application/json',
        ...giteaAuthHeadersForBaseUrl(baseUrl, config)
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      // Older servers return a router 404 for the missing exact-lookup route.
      if (
        response.status === 404 &&
        options.allowNotFound === 'api' &&
        response.headers.get('content-type')?.includes('application/json')
      ) {
        const error: { message?: unknown; url?: unknown } | null = await response.json()
        if (typeof error?.message === 'string' && typeof error.url === 'string') {
          return null
        }
      }
      await cancelUnreadResponseBody(response)
      // Why: listing 404s still signal repository or access failures.
      if (throwOnFailure && !(options.allowNotFound === true && response.status === 404)) {
        throw new Error(`Gitea request failed: HTTP ${response.status}`)
      }
      return null
    }
    const data: T | null = await response.json()
    if (data === null && throwOnFailure) {
      throw new Error('Gitea returned an empty response')
    }
    return data
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  }
}

/** Same as requestJsonAtBase but also reports whether the listing has a next page (Link header). */
export async function requestJsonPageAtBase<T>(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions = {},
  throwOnFailure = false
): Promise<{ data: T; hasMore?: boolean } | null> {
  const config = getGiteaAuthConfig()
  try {
    const response = await mainSessionFetch(apiUrl(baseUrl, path, options.searchParams), {
      headers: {
        Accept: 'application/json',
        ...giteaAuthHeadersForBaseUrl(baseUrl, config)
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      await cancelUnreadResponseBody(response)
      if (throwOnFailure && !(options.allowNotFound === true && response.status === 404)) {
        throw new Error(`Gitea request failed: HTTP ${response.status}`)
      }
      return null
    }
    // A JSON null body keeps requestJsonAtBase's contract: a failed page (null
    // in lenient mode, the empty-response error in strict), never a success
    // wrapping null that a spread over the list would blow up on.
    const data: T | null = await response.json()
    if (data === null && throwOnFailure) {
      throw new Error('Gitea returned an empty response')
    }
    if (data === null) {
      return null
    }
    // An absent Link header (older servers never send one) keeps the length
    // heuristic: hasMore undefined lets the scanner fall back to list.length.
    const link = response.headers.get('link')
    return {
      data,
      hasMore: link === null ? undefined : /rel="next"/.test(link)
    }
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  }
}
