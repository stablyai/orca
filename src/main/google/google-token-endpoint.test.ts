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

  it('keeps the method, body, and redirect from a Request', async () => {
    const seen: {
      url: string
      method: string | undefined
      body: string | undefined
      redirect: RequestRedirect | undefined
    }[] = []
    setMainHttpClient({
      fetch: async (url, init) => {
        // Session fetch rebuilds a Request, which rejects a streamed body.
        if (init?.body != null && !(init.body instanceof ArrayBuffer)) {
          throw new TypeError('RequestInit: duplex option is required when sending a body.')
        }
        const body = init?.body == null ? undefined : new TextDecoder().decode(init.body)
        seen.push({ url, method: init?.method, body, redirect: init?.redirect })
        return new Response(null, { status: 204 })
      },
      proxySession: () => null
    })

    const response = await defaultGoogleHttp(
      new Request(TOKEN_URL, { method: 'POST', body: 'token=x', redirect: 'error' })
    )

    expect(response.status).toBe(204)
    expect(seen).toEqual([{ url: TOKEN_URL, method: 'POST', body: 'token=x', redirect: 'error' }])
  })
})
