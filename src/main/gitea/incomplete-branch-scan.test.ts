import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getGiteaPullRequestForBranch, getGiteaPullRequestForBranchOrThrow } from './client'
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

it('keeps found reviews but cannot confirm absence from a capped list', async () => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  const review = (number: number, branch: string) => ({
    number,
    title: 'Existing review',
    state: 'open',
    html_url: `https://gitea.example/team/repo/pulls/${number}`,
    head: { ref: branch }
  })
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

it('follows Link headers past pages the server capped below the requested size', async () => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret')
  const listed: { page: string | null; authorization: string | null }[] = []
  setMainHttpClient({
    fetch: async (target: string | URL, init?: RequestInit) => {
      const url = new URL(target)
      if (!url.pathname.endsWith('/pulls')) {
        return new Response(null, { status: 404 })
      }
      const page = url.searchParams.get('page')
      listed.push({ page, authorization: new Headers(init?.headers).get('authorization') })
      const first = page === '1' ? 1 : 21
      const rel = page === '1' ? 'next' : 'prev'
      return Response.json(
        Array.from({ length: 20 }, (_, index) => ({
          number: first + index,
          title: 'Existing review',
          state: 'open',
          html_url: `https://gitea.example/team/repo/pulls/${first + index}`,
          head: { ref: first + index === 25 ? 'second-page' : 'unrelated' }
        })),
        { headers: { Link: `<https://gitea.example/api/v1/pulls>; rel="${rel}"` } }
      )
    },
    proxySession: () => null
  })

  await expect(getGiteaPullRequestForBranch('/repo', 'second-page')).resolves.toMatchObject({
    number: 25
  })
  expect(listed).toEqual([
    { page: '1', authorization: 'token secret' },
    { page: '2', authorization: 'token secret' }
  ])
})
