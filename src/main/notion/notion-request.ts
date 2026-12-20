import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import { ensureElectronProxyFromEnvironment } from '../network/proxy-settings'
import { withSpan } from '../observability/tracer'
import { NotionApiError, toNotionApiError } from './notion-api-error'

export const NOTION_API_BASE_URL = 'https://api.notion.com'
export const NOTION_API_VERSION = '2025-09-03'
const REQUEST_TIMEOUT_MS = 30_000
const MAX_RATE_LIMIT_RETRIES = 3
// A longer Retry-After is handed back to the caller instead of holding the request open.
const MAX_RETRY_AFTER_SECONDS = 60

export type NotionRequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: Record<string, unknown>
  signal?: AbortSignal
  sleep?: (ms: number) => Promise<void>
}

// Rejecting here keeps a malformed token out of the fetch header error, which would echo it.
export function normalizeNotionToken(token: string): string {
  const trimmed = token.trim()
  if (!/^[\x21-\x7e]+$/.test(trimmed)) {
    throw new NotionApiError('Enter a valid Notion internal integration token.')
  }
  return trimmed
}

function parseRetryAfter(value: string | null): number {
  const seconds = value === null || value.trim() === '' ? Number.NaN : Number(value)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : 1
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

async function send(url: string, token: string, options: NotionRequestOptions): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const client = getMainHttpClient()
  try {
    await ensureElectronProxyFromEnvironment({ probeUrl: NOTION_API_BASE_URL })
    return await client.fetch(url, {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': NOTION_API_VERSION,
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    })
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    throw new NotionApiError('Could not reach Notion. Check your network and try again.')
  }
}

export async function notionRequest<T>(
  token: string,
  path: string,
  options: NotionRequestOptions = {}
): Promise<T> {
  const bearer = normalizeNotionToken(token)
  return withSpan('notion.request', async () => {
    for (let attempt = 0; ; attempt++) {
      const response = await send(`${NOTION_API_BASE_URL}${path}`, bearer, options)
      const body = await readFetchResponseJsonWithinLimit<unknown>(response).catch(() => null)
      if (response.ok) {
        if (body === null || typeof body !== 'object') {
          throw new NotionApiError('Notion returned an unreadable response.', response.status)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller names the documented shape of the Notion endpoint it requests.
        return body as T
      }
      const retryAfter =
        response.status === 429 ? parseRetryAfter(response.headers.get('Retry-After')) : null
      if (
        retryAfter === null ||
        retryAfter > MAX_RETRY_AFTER_SECONDS ||
        attempt >= MAX_RATE_LIMIT_RETRIES
      ) {
        throw toNotionApiError(response.status, body, retryAfter)
      }
      await (options.sleep ?? defaultSleep)(retryAfter * 1000)
      options.signal?.throwIfAborted()
    }
  })
}

type NotionList<T> = { results?: T[]; has_more?: boolean; next_cursor?: string | null }

/** Follows Notion's cursor pagination: GET lists take the cursor in the query, POST queries in the body. */
export async function collectNotionPages<T>(
  token: string,
  path: string,
  options: NotionRequestOptions & { maxPages?: number } = {}
): Promise<{ results: T[]; truncated: boolean }> {
  const { maxPages = 50, ...request } = options
  const results: T[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  for (let page = 0; page < maxPages; page++) {
    const paging: Record<string, string> = cursor ? { start_cursor: cursor } : {}
    let url = path
    let body = request.body
    if ((request.method ?? 'GET') === 'GET') {
      const query = new URLSearchParams({ page_size: '100', ...paging })
      url = `${path}${path.includes('?') ? '&' : '?'}${query}`
    } else {
      body = { ...body, page_size: 100, ...paging }
    }
    const list: NotionList<T> = await notionRequest(token, url, { ...request, body })
    results.push(...(list.results ?? []))
    if (!list.has_more || !list.next_cursor || seen.has(list.next_cursor)) {
      return { results, truncated: false }
    }
    cursor = list.next_cursor
    seen.add(cursor)
  }
  return { results, truncated: true }
}
