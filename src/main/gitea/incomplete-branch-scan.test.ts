import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getGiteaPullRequestForBranchOrThrow } from './client'
import { _resetGiteaPullRequestScanCache } from './pull-request-scan-cache'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  })
}))

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

const review = (number: number, branch: string) => ({
  number,
  title: 'Existing review',
  state: 'open',
  html_url: `https://gitea.example/team/repo/pulls/${number}`,
  head: { ref: branch }
})

it('finds a branch on the next page when Gitea caps the requested page size', async () => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  setMainHttpClient({
    fetch: async (target) => {
      const url = new URL(target)
      if (url.searchParams.get('page') === '2') {
        return Response.json([review(7, 'fix')])
      }
      url.searchParams.set('page', '2')
      return Response.json(
        Array.from({ length: 20 }, (_, i) => review(27 - i, `other-${i}`)),
        { headers: { Link: `<${url}>; rel="next",<${url}>; rel="last"`, 'X-Total-Count': '21' } }
      )
    },
    proxySession: () => null
  })

  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix')).resolves.toMatchObject({
    number: 7
  })
})

it('keeps found reviews but cannot confirm absence from a capped list', async () => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  setMainHttpClient({
    fetch: async (target: string | URL) => {
      const input = new URL(target)
      if (input.pathname.endsWith('/pulls/700')) {
        return Response.json(review(700, 'linked'))
      }
      if (input.pathname.endsWith('/pulls/701')) {
        return new Response(null, { status: 404 })
      }
      expect(input.pathname).toBe('/api/v1/repos/team/repo/pulls')
      const page = Number(input.searchParams.get('page'))
      return Response.json(
        Array.from({ length: 50 }, (_, index) => {
          const number = (page - 1) * 50 + index + 1
          return review(number, number === 1 ? 'found' : 'unrelated')
        })
      )
    },
    proxySession: () => null
  })

  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'missing')).rejects.toThrow(
    'Gitea pull request scan is incomplete'
  )
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'missing', 701)).rejects.toThrow(
    'Gitea pull request scan is incomplete'
  )
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'found')).resolves.toMatchObject({
    number: 1,
    state: 'open'
  })
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'linked', 700)).resolves.toMatchObject({
    number: 700,
    state: 'open'
  })
})

it('confirms absence after reaching the end of the list', async () => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  setMainHttpClient({ fetch: async () => Response.json([]), proxySession: () => null })

  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'missing')).resolves.toBeNull()
})
