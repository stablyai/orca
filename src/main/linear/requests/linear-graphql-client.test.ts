import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { LinearClient, LinearGraphQLClient } from './linear-graphql-client'

afterEach(() => {
  setMainHttpClient(null)
})

it('routes GraphQL requests through the main HTTP client so Orca proxy settings apply', async () => {
  const seen: {
    url: string
    credentials: RequestInit['credentials']
    authorization: string | null
  }[] = []
  setMainHttpClient({
    fetch: async (url, init) => {
      seen.push({
        url: String(url),
        credentials: init?.credentials,
        authorization: new Headers(init?.headers).get('authorization')
      })
      return Response.json({ data: { viewer: { id: 'viewer-1' } } })
    },
    proxySession: () => null
  })

  const client = new LinearGraphQLClient({
    apiUrl: 'http://127.0.0.1:9/graphql',
    apiKey: 'lin_api_key'
  })
  const data = await client.request<{ viewer: { id: string } }>('query { viewer { id } }')

  expect(data.viewer.id).toBe('viewer-1')
  expect(seen).toEqual([
    {
      url: 'http://127.0.0.1:9/graphql',
      credentials: 'omit',
      authorization: 'lin_api_key'
    }
  ])
})

function teamClientFor(pages: { nodes: unknown[]; pageInfo: unknown }[]): LinearClient {
  let call = 0
  setMainHttpClient({
    fetch: async () =>
      Response.json({ data: { teams: pages[Math.min(call++, pages.length - 1)] } }),
    proxySession: () => null
  })
  return new LinearClient({ apiUrl: 'http://127.0.0.1:9/graphql', apiKey: 'test-key' })
}

it('rejects a team page that claims another page but gives no cursor', async () => {
  const client = teamClientFor([
    {
      nodes: [{ id: 't1', name: 'One', key: 'ONE' }],
      pageInfo: { hasNextPage: true, endCursor: null }
    }
  ])
  const page = await client.teams()

  await expect(page.fetchNext()).rejects.toThrow(/did not advance its cursor/)
})

it('stops when Linear repeats a cursor instead of accumulating pages forever', async () => {
  const node = (n: number) => ({ id: `t${n}`, name: `Team ${n}`, key: `T${n}` })
  const client = teamClientFor([
    { nodes: [node(1)], pageInfo: { hasNextPage: true, endCursor: 'cursor-a' } },
    { nodes: [node(2)], pageInfo: { hasNextPage: true, endCursor: 'cursor-b' } },
    { nodes: [node(3)], pageInfo: { hasNextPage: true, endCursor: 'cursor-a' } }
  ])
  const page = await client.teams()

  await page.fetchNext()
  await page.fetchNext()
  await expect(page.fetchNext()).rejects.toThrow(/did not advance its cursor/)
  expect(page.nodes.map((team) => team.id)).toEqual(['t1', 't2', 't3'])
})

it('leaves a final team page with no next page and no cursor valid', async () => {
  const client = teamClientFor([
    {
      nodes: [{ id: 't1', name: 'One', key: 'ONE' }],
      pageInfo: { hasNextPage: false, endCursor: null }
    }
  ])
  const page = await client.teams()

  await expect(page.fetchNext()).resolves.toBe(page)
})
