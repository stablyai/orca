import type { MainHttpClient } from '../network/http-client'

export const FAKE_NOTION_TOKEN = 'ntn_synthetic_test_token'

type FakeFailure = { status: number; code: string; retryAfter?: string }

/** In-memory stand-in for api.notion.com with synthetic data only. */
export function createFakeNotionApi(
  options: {
    pageCount?: number
    pageSize?: number
    /** Answers paths of its own, ahead of the built-in search and user lists. */
    route?: (
      pathname: string,
      request: { method: string; searchParams: URLSearchParams; body: unknown }
    ) => unknown
  } = {}
) {
  const { pageCount = 0, pageSize = 2, route } = options
  const pages = Array.from({ length: pageCount }, (_, index) => ({
    object: 'page',
    id: `fake-page-${index + 1}`
  }))
  const failures: FakeFailure[] = []
  const requests: { method: string; path: string }[] = []
  const writes: unknown[] = []

  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers })
  const failure = ({ status, code, retryAfter }: FakeFailure) =>
    reply(
      status,
      { object: 'error', status, code, message: `fake ${code}` },
      retryAfter === undefined ? {} : { 'Retry-After': retryAfter }
    )

  const client: MainHttpClient = {
    proxySession: () => null,
    async fetch(url, init) {
      const { pathname, searchParams } = new URL(url)
      const method = init?.method ?? 'GET'
      requests.push({ method, path: pathname })
      if (method === 'PATCH' || pathname === '/v1/comments') {
        writes.push(JSON.parse(String(init?.body)))
      }
      const headers = new Headers(init?.headers)
      const queued = failures.shift()
      if (queued) {
        return failure(queued)
      }
      if (headers.get('Authorization') !== `Bearer ${FAKE_NOTION_TOKEN}`) {
        return failure({ status: 401, code: 'unauthorized' })
      }
      if (!headers.get('Notion-Version')) {
        return failure({ status: 400, code: 'missing_version' })
      }
      if (pathname === '/v1/users/me') {
        return reply(200, {
          object: 'user',
          id: 'fake-bot-id',
          type: 'bot',
          name: 'Fake Integration',
          bot: { workspace_name: 'Fake Workspace' }
        })
      }
      const body = route?.(pathname, {
        method,
        searchParams,
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      })
      if (body !== undefined) {
        return reply(200, body)
      }
      if (pathname === '/v1/search' || pathname === '/v1/users') {
        const params =
          method === 'GET' ? Object.fromEntries(searchParams) : JSON.parse(String(init?.body))
        const start = Number(params.start_cursor ?? 0)
        const end = start + Math.min(pageSize, Number(params.page_size ?? 100))
        return reply(200, {
          object: 'list',
          results: pages.slice(start, end),
          has_more: end < pages.length,
          next_cursor: end < pages.length ? String(end) : null
        })
      }
      return failure({ status: 404, code: 'object_not_found' })
    }
  }

  return {
    client,
    requests,
    writes,
    failNext: (...queued: FakeFailure[]) => failures.push(...queued)
  }
}
