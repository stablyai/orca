import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { getGiteaAuthConfig, giteaTokenForBaseUrl, type GiteaAuthConfig } from './auth-config'
import { mainSessionFetch } from '../network/main-session-fetch'

const REQUEST_TIMEOUT_MS = 5000

export type GiteaRequestOptions = {
  searchParams?: Record<string, string | number>
  timeoutMs?: number
  // Why: only a single-resource fetch may read 404 as "absent". See requestJsonAtBase.
  allowNotFound?: true | 'api'
  // Resolved by resolveGiteaAuth; omitted, ORCA_GITEA_TOKEN goes only to its configured URL.
  token?: string | null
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

async function requestJsonResponseAtBase<T>(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions,
  throwOnFailure: boolean
): Promise<{ data: T; headers: Headers } | null> {
  const token =
    options.token === undefined
      ? giteaTokenForBaseUrl(baseUrl, options.authConfig ?? (await getGiteaAuthConfig()))
      : options.token
  try {
    const response = await mainSessionFetch(apiUrl(baseUrl, path, options.searchParams), {
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `token ${token}` } : {})
      },
      // A token never follows a redirect; anonymous reads keep following them.
      redirect: token ? 'error' : 'follow',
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
    if (data === null) {
      if (throwOnFailure) {
        throw new Error('Gitea returned an empty response')
      }
      return null
    }
    return { data, headers: response.headers }
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  }
}

export async function requestJsonAtBase<T>(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions = {},
  // Creation needs transport/auth failures distinguished from confirmed absence.
  throwOnFailure = false
): Promise<T | null> {
  const response = await requestJsonResponseAtBase<T>(baseUrl, path, options, throwOnFailure)
  return response ? response.data : null
}

function hasNextPage(link: string | null): boolean | undefined {
  // Gateways may unquote `rel="next"`; URLs and quoted values match whole so text inside them is ignored.
  const tokens = (link ?? '').matchAll(
    /<[^<>]*>|(?<![^\s;,>"])rel\s*=\s*(?:"([^"]*)"|([^\s;,"]+))|"(?:\\.|[^"\\])*"/gi
  )
  const relations = [...tokens].flatMap((match) =>
    (match[1] ?? match[2] ?? '').toLowerCase().split(/\s+/)
  )
  if (relations.includes('next')) {
    return true
  }
  return relations.some((relation) => ['first', 'prev', 'previous', 'last'].includes(relation))
    ? false
    : undefined
}

/** `hasMore` is undefined when the server sent no pagination links. */
export async function requestJsonPageAtBase<T>(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions = {},
  throwOnFailure = false
): Promise<{ list: T[]; hasMore?: boolean } | null> {
  const response = await requestJsonResponseAtBase<T[]>(baseUrl, path, options, throwOnFailure)
  return (
    response && {
      list: response.data,
      hasMore: hasNextPage(response.headers.get('link'))
    }
  )
}
