import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getBitbucketRepoRef: async () => ({ workspace: 'team', repoSlug: 'repo' })
}))

import { getBitbucketPullRequest } from './client'

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

function stubStatusPages(pages: (string[] | null)[]): string[] {
  vi.stubEnv('ORCA_BITBUCKET_ACCESS_TOKEN', 'test-token')
  const statusUrls: string[] = []
  setMainHttpClient({
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      if (!url.pathname.endsWith('/statuses')) {
        return Response.json({
          id: 1,
          title: 'A change',
          state: 'OPEN',
          links: { html: { href: 'https://bitbucket.org/team/repo/pull-requests/1' } },
          source: { commit: { hash: 'head' } }
        })
      }
      statusUrls.push(url.toString())
      const page = Number(url.searchParams.get('page') ?? '1')
      if (pages[page - 1] === null) {
        return new Response(null, { status: 503 })
      }
      return Response.json({
        values: pages[page - 1]!.map((state) => ({
          state,
          key: 'unit',
          name: 'Unit tests',
          url: 'https://ci.example.com/build/1'
        })),
        ...(page < pages.length
          ? { next: `https://elsewhere.example/statuses?pagelen=100&page=${page + 1}` }
          : {})
      })
    },
    proxySession: () => null
  })
  return statusUrls
}

it('reads every status page before reporting checks passed', async () => {
  const statusUrls = stubStatusPages([['SUCCESSFUL'], ['SUCCESSFUL']])
  expect(await getBitbucketPullRequest('/repo', 1)).toMatchObject({
    status: 'success',
    checksSummary: { total: 2, passed: 2 },
    bitbucketBuilds: {
      complete: true,
      values: [
        {
          id: 'unit',
          name: 'Unit tests',
          state: 'SUCCESSFUL',
          url: 'https://ci.example.com/build/1'
        },
        {
          id: 'unit',
          name: 'Unit tests',
          state: 'SUCCESSFUL',
          url: 'https://ci.example.com/build/1'
        }
      ]
    }
  })
  expect(statusUrls[1]).toBe(
    'https://api.bitbucket.org/2.0/repositories/team/repo/commit/head/statuses?pagelen=100&page=2'
  )
})

it('reports a failure that only appears on a later page', async () => {
  stubStatusPages([['SUCCESSFUL'], ['FAILED']])
  expect(await getBitbucketPullRequest('/repo', 1)).toMatchObject({
    status: 'failure',
    checksSummary: { total: 2, failed: 1 }
  })
})

it('does not report checks passed when pages remain past the cap', async () => {
  const statusUrls = stubStatusPages(Array.from({ length: 6 }, () => ['SUCCESSFUL']))
  const pr = await getBitbucketPullRequest('/repo', 1)
  expect(pr?.status).toBe('neutral')
  expect(pr?.checksSummary).toBeUndefined()
  expect(statusUrls).toHaveLength(5)
  expect(pr?.bitbucketBuilds?.complete).toBe(false)
  expect(pr?.bitbucketBuilds?.values).toHaveLength(5)
})

it('keeps reported builds without marking a failed continuation green', async () => {
  stubStatusPages([['SUCCESSFUL'], null])
  const pr = await getBitbucketPullRequest('/repo', 1)
  expect(pr?.status).toBe('neutral')
  expect(pr?.checksSummary).toBeUndefined()
  expect(pr?.bitbucketBuilds).toEqual({
    complete: false,
    values: [
      { id: 'unit', name: 'Unit tests', state: 'SUCCESSFUL', url: 'https://ci.example.com/build/1' }
    ]
  })
})

it('bounds an oversized status page and marks its omitted builds incomplete', async () => {
  stubStatusPages([Array.from({ length: 101 }, () => 'SUCCESSFUL')])
  const pr = await getBitbucketPullRequest('/repo', 1)
  expect(pr?.status).toBe('neutral')
  expect(pr?.bitbucketBuilds?.complete).toBe(false)
  expect(pr?.bitbucketBuilds?.values).toHaveLength(100)
})
