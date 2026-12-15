import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { skillCloudRequest } from './skill-cloud-request'

describe('skillCloudRequest', () => {
  afterEach(() => setMainHttpClient(null))

  it("sends skill Cloud requests through the app's session fetch", async () => {
    const sessionFetch = vi.fn(async (_url: string | URL, _init?: RequestInit) =>
      Response.json({ packages: [] })
    )
    setMainHttpClient({ fetch: sessionFetch, proxySession: () => null })

    await expect(
      skillCloudRequest({
        apiUrl: 'https://share.onorca.dev',
        path: '/v1/skill-packages',
        authToken: 'token-1',
        signal: undefined
      })
    ).resolves.toEqual({ packages: [] })
    expect(String(sessionFetch.mock.calls[0]?.[0])).toBe(
      'https://share.onorca.dev/v1/skill-packages'
    )
    expect(sessionFetch.mock.calls[0]?.[1]).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: expect.objectContaining({ authorization: 'Bearer token-1' })
    })
  })
})
