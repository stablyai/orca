import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from './http-client'
import { mainSessionFetch } from './main-session-fetch'

describe('mainSessionFetch', () => {
  afterEach(() => setMainHttpClient(null))

  it('sends through the main HTTP client without session cookies or HTTP caching', async () => {
    const fetch = vi.fn(async () => new Response('{}'))
    setMainHttpClient({ fetch, proxySession: () => null })

    await mainSessionFetch(new URL('https://cloud.example/v1/session'), { method: 'POST' })
    expect(fetch).toHaveBeenCalledWith('https://cloud.example/v1/session', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store'
    })
    await expect(mainSessionFetch(new Request('https://cloud.example/'))).rejects.toThrow(TypeError)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
