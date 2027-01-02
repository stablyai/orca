import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { getGiteaAuthConfig, giteaAuthHeadersForBaseUrl, type GiteaAuthConfig } from './auth-config'
import { mainSessionFetch } from '../network/main-session-fetch'

const REQUEST_TIMEOUT_MS = 5000

/** A Gitea answer the caller refused; `status` is null when the transport itself failed. */
export class GiteaRequestError extends Error {
  readonly status: number | null

  constructor(message: string, status: number | null = null) {
    super(message)
    this.name = 'GiteaRequestError'
    this.status = status
  }
}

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

export async function requestJsonResponseAtBase<T>(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions,
  throwOnFailure: boolean
): Promise<{ data: T; headers: Headers } | null> {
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
        throw new GiteaRequestError(
          `Gitea request failed: HTTP ${response.status}`,
          response.status
        )
      }
      return null
    }
    const data: T | null = await response.json()
    if (data === null) {
      if (throwOnFailure) {
        throw new GiteaRequestError('Gitea returned an empty response')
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

export function hasNextPage(link: string | null): boolean | undefined {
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

/** `hasMore` is undefined when the server sent no pagination links; `totalCount` when it sent no count. */
export async function requestJsonPageAtBase<T>(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions = {},
  throwOnFailure = false
): Promise<{ list: T[]; hasMore?: boolean; totalCount?: number } | null> {
  const response = await requestJsonResponseAtBase<T[]>(baseUrl, path, options, throwOnFailure)
  // Why explicit: Number(null) is 0, which would read as an empty list rather than an uncounted one.
  const countHeader = response?.headers.get('x-total-count') ?? ''
  const totalCount = countHeader === '' ? Number.NaN : Number(countHeader)
  return (
    response && {
      list: response.data,
      hasMore: hasNextPage(response.headers.get('link')),
      ...(Number.isFinite(totalCount) ? { totalCount } : {})
    }
  )
}

/** A Gitea answer with this HTTP status, as opposed to a transport failure or a different status. */
export function isGiteaRequestStatus(error: unknown, status: number): boolean {
  return error instanceof GiteaRequestError && error.status === status
}

/** A text answer (a pull request's `.diff`); `null` when it failed and `throwOnFailure` is off. */
export async function requestTextAtBase(
  baseUrl: string,
  path: string,
  options: GiteaRequestOptions = {},
  maxBytes: number,
  throwOnFailure = true
): Promise<string | null> {
  const config = options.authConfig ?? (await getGiteaAuthConfig())
  try {
    const response = await mainSessionFetch(apiUrl(baseUrl, path, options.searchParams), {
      headers: {
        Accept: 'text/plain',
        ...giteaAuthHeadersForBaseUrl(baseUrl, config)
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) {
      await cancelUnreadResponseBody(response)
      if (throwOnFailure) {
        throw new GiteaRequestError(
          `Gitea request failed: HTTP ${response.status}`,
          response.status
        )
      }
      return null
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await cancelUnreadResponseBody(response)
      throw new GiteaRequestError('Gitea returned a diff that is too large to read on a phone')
    }
    if (!response.body) {
      return ''
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new GiteaRequestError('Gitea returned a diff that is too large to read on a phone')
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const text = Buffer.concat(chunks, totalBytes).toString('utf8')
    // Invalid UTF-8 bytes expand into 3-byte U+FFFD replacement characters during decoding.
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new GiteaRequestError('Gitea returned a diff that is too large to read on a phone')
    }
    return text
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  }
}
