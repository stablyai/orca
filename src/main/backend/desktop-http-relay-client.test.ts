import { afterEach, describe, expect, it } from 'vitest'
import { DESKTOP_JIRA_HTTP_FETCH_METHOD } from '../../shared/backend/desktop-http-contract'
import { relayDesktopHttpFetch } from '../host/desktop-http-relay'
import { setMainHttpClient } from '../network/http-client'
import { createDesktopHttpRelayFetch } from './desktop-http-relay-client'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00])

describe('desktop HTTP relay', () => {
  afterEach(() => setMainHttpClient(null))

  it('returns the exact body and every header across the backend-to-main hop', async () => {
    const headers: [string, string][] = Array.from({ length: 300 }, (_, i) => [`x-h${i}`, 'v'])
    setMainHttpClient({
      fetch: async () =>
        new Response(PNG, { headers: [['content-type', 'text/plain; charset=utf-8'], ...headers] }),
      proxySession: () => null
    })
    const lifetime = new AbortController()
    const relayFetch = createDesktopHttpRelayFetch(
      (_method, params, signal) => relayDesktopHttpFetch(params, signal ?? lifetime.signal),
      DESKTOP_JIRA_HTTP_FETCH_METHOD,
      lifetime.signal
    )

    const response = await relayFetch('https://jira.example.test/a', {})

    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...PNG])
    expect(response.headers.get('x-h299')).toBe('v')
  })
})
