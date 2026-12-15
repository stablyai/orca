import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { requestJsonPageAtBase } from './api-request'

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

it('keeps a JSON null body from masquerading as a successful page', async () => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  setMainHttpClient({
    fetch: async (target: string | URL) => {
      const input = new URL(target)
      if (input.searchParams.get('page') === '2') {
        return new Response('null', {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      return Response.json([{ iid: 7 }], {
        headers: { Link: '<https://gitea.example/api/v1/repos/team/repo/pulls?page=2>; rel="next"' }
      })
    },
    proxySession: () => null
  })

  // A real page wraps with its Link header intact.
  await expect(
    requestJsonPageAtBase<unknown[]>('https://gitea.example/api/v1', '/repos/team/repo/pulls')
  ).resolves.toEqual({ data: [{ iid: 7 }], hasMore: true })

  // A JSON null body keeps requestJsonAtBase's contract: lenient mode reports a failed page.
  await expect(
    requestJsonPageAtBase<unknown[]>('https://gitea.example/api/v1', '/repos/team/repo/pulls', {
      searchParams: { page: '2' }
    })
  ).resolves.toBeNull()

  // Strict mode throws instead of handing back a successful null-data page.
  await expect(
    requestJsonPageAtBase<unknown[]>(
      'https://gitea.example/api/v1',
      '/repos/team/repo/pulls',
      { searchParams: { page: '2' } },
      true
    )
  ).rejects.toThrow('Gitea returned an empty response')
})
