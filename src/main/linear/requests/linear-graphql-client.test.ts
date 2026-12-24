import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { LinearGraphQLClient } from './linear-graphql-client'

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
