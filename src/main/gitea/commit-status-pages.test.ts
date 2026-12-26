import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getGiteaPullRequest } from './client'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  })
}))

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

/** Like Gitea: newest update first, and `state` covers only the statuses on the page. */
function serveStatuses(newestFirst: string[], options: { maxPage?: number; failPage?: number }) {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  const pages: number[] = []
  setMainHttpClient({
    fetch: async (target: string | URL) => {
      const url = new URL(target)
      if (url.pathname.endsWith('/pulls/7')) {
        return Response.json({
          number: 7,
          title: 'Add search',
          state: 'open',
          html_url: 'https://gitea.example/team/repo/pulls/7',
          head: { ref: 'search', sha: 'abc123' }
        })
      }
      expect(url.pathname).toBe('/api/v1/repos/team/repo/commits/abc123/status')
      const page = Number(url.searchParams.get('page') ?? 1)
      pages.push(page)
      if (page === options.failPage) {
        return new Response(null, { status: 502 })
      }
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 30), options.maxPage ?? 50)
      const statuses = newestFirst.slice((page - 1) * limit, page * limit)
      const state =
        ['failure', 'pending'].find((candidate) => statuses.includes(candidate)) ?? 'success'
      return Response.json(
        { state, total_count: statuses.length, statuses: statuses.map((status) => ({ status })) },
        { headers: { 'X-Total-Count': String(newestFirst.length) } }
      )
    },
    proxySession: () => null
  })
  return pages
}

const passed = (count: number) => Array.from({ length: count }, () => 'success')

it.each([
  ['a check that failed early', [...passed(60), 'failure'], 'failure'],
  ['checks still waiting to run', [...passed(60), 'pending'], 'pending'],
  ['only passed checks', passed(61), 'success']
])('reads every page of commit statuses: %s', async (_name, statuses, expected) => {
  serveStatuses(statuses, {})

  await expect(getGiteaPullRequest('/repo', 7)).resolves.toMatchObject({ status: expected })
})

it('keeps reading when the server allows fewer statuses per page', async () => {
  serveStatuses([...passed(25), 'failure'], { maxPage: 10 })

  await expect(getGiteaPullRequest('/repo', 7)).resolves.toMatchObject({ status: 'failure' })
})

it('does not report passed checks when a later page could not be read', async () => {
  serveStatuses([...passed(60), 'failure'], { failPage: 2 })

  await expect(getGiteaPullRequest('/repo', 7)).resolves.toMatchObject({ status: 'neutral' })
})

it('asks once when every status fits on one page', async () => {
  const pages = serveStatuses(passed(12), {})

  await expect(getGiteaPullRequest('/repo', 7)).resolves.toMatchObject({ status: 'success' })
  expect(pages).toEqual([1])
})
