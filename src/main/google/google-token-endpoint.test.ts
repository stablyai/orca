import { afterEach, describe, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { defaultGoogleHttp } from './google-token-endpoint'

const TOKEN_URL = 'https://oauth2.googleapis.com/token'

afterEach(() => {
  setMainHttpClient(null)
})

describe('defaultGoogleHttp', () => {
  it('sends Google token calls through the desktop HTTP client', async () => {
    const seen: string[] = []
    setMainHttpClient({
      fetch: (url) => {
        seen.push(url)
        return Promise.resolve(new Response(null, { status: 204 }))
      },
      proxySession: () => null
    })

    const response = await defaultGoogleHttp(TOKEN_URL, { method: 'POST' })

    expect(response.status).toBe(204)
    expect(seen).toEqual([TOKEN_URL])
  })

  it('keeps the method and body from a Request', async () => {
    const seen: { url: string; method: string | undefined; body: string | undefined }[] = []
    setMainHttpClient({
      fetch: async (url, init) => {
        const body = init?.body === undefined ? undefined : await new Response(init.body).text()
        seen.push({ url, method: init?.method, body })
        return new Response(null, { status: 204 })
      },
      proxySession: () => null
    })

    const response = await defaultGoogleHttp(
      new Request(TOKEN_URL, { method: 'POST', body: 'token=x' })
    )

    expect(response.status).toBe(204)
    expect(seen).toEqual([{ url: TOKEN_URL, method: 'POST', body: 'token=x' }])
  })
})
