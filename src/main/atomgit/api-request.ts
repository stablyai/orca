import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { atomGitAuthHeadersForBaseUrl } from './auth-config'
import { mainSessionFetch } from '../network/main-session-fetch'

const REQUEST_TIMEOUT_MS = 5000

export type AtomGitRequestOptions = {
  searchParams?: Record<string, string | number>
  timeoutMs?: number
  // Why: only a single-resource fetch may read 404 as "absent". See requestJsonAtBase.
  allowNotFound?: true | 'api'
}

function apiUrl(
  baseUrl: string,
  path: string,
  searchParams?: AtomGitRequestOptions['searchParams']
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
  options: AtomGitRequestOptions = {},
  // Creation needs transport/auth failures distinguished from confirmed absence.
  throwOnFailure = false
): Promise<T | null> {
  try {
    const response = await mainSessionFetch(apiUrl(baseUrl, path, options.searchParams), {
      headers: {
        Accept: 'application/json',
        ...atomGitAuthHeadersForBaseUrl(baseUrl)
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      if (response.status === 404 && options.allowNotFound === 'api') {
        // Older API revisions return a router 404 for the missing exact-lookup route.
        if (response.headers.get('content-type')?.includes('application/json')) {
          const error: { message?: unknown; url?: unknown } | null = await response.json()
          if (typeof error?.message === 'string' && typeof error.url === 'string') {
            return null
          }
        }
      }
      await cancelUnreadResponseBody(response)
      // Why: listing 404s still signal repository or access failures.
      if (throwOnFailure && !(options.allowNotFound === true && response.status === 404)) {
        throw new Error(`AtomGit request failed: HTTP ${response.status}`)
      }
      return null
    }
    const data: T | null = await response.json()
    if (data === null && throwOnFailure) {
      throw new Error('AtomGit returned an empty response')
    }
    return data
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  }
}
