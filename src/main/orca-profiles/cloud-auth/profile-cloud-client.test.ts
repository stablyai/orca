import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { getOrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { exchangeOrcaCloudAuthCode, OrcaCloudRequestError } from './profile-cloud-client'

const AUTH_ORIGIN = 'https://auth.example.test'

function fixtureConfig() {
  const state = getOrcaCloudAuthConfig(
    { ORCA_CLOUD_API_URL: AUTH_ORIGIN, ORCA_CLOUD_CLIENT_ID: 'orca-desktop' },
    false
  )
  if (!state.configured) {
    throw new Error('Expected configured auth fixture')
  }
  return state.config
}

const EXCHANGE_ARGS = {
  code: 'auth-code-fixture',
  codeVerifier: 'verifier-fixture',
  nonce: 'nonce-fixture',
  redirectUri: 'http://127.0.0.1:43123/auth/callback',
  state: 'state-fixture',
  localProfileId: 'profile-fixture'
}

const SESSION_PAYLOAD = {
  accessToken: 'access-fixture',
  refreshToken: 'refresh-fixture',
  expiresAt: 1_900_000_000_000,
  cloud: {
    cloudProfileId: 'cloud-profile-fixture',
    userId: 'user-fixture',
    email: 'member@example.test'
  },
  capabilities: { flags: {}, refreshedAt: 1_800_000_000_000 }
}

describe('profile-cloud-client postJson transport', () => {
  afterEach(() => {
    setMainHttpClient(null)
    vi.unstubAllGlobals()
  })

  it('uses the main HTTP client with credentials omitted and cache disabled', async () => {
    const chromiumFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json(SESSION_PAYLOAD)
    )
    const nodeFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => {
      throw new Error('node fetch should not run when Chromium succeeds')
    })
    setMainHttpClient({ fetch: chromiumFetch, proxySession: () => null })
    vi.stubGlobal('fetch', nodeFetch)

    const session = await exchangeOrcaCloudAuthCode(fixtureConfig(), EXCHANGE_ARGS)

    expect(session.accessToken).toBe('access-fixture')
    expect(chromiumFetch).toHaveBeenCalledTimes(1)
    expect(nodeFetch).not.toHaveBeenCalled()
    const [url, init] = chromiumFetch.mock.calls[0]
    expect(url).toBe(`${AUTH_ORIGIN}/v1/desktop/auth/session`)
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('error')
    expect(init?.credentials).toBe('omit')
    expect(init?.cache).toBe('no-store')
  })

  it('retries once with globalThis.fetch when the Chromium call throws at the network level', async () => {
    const chromiumFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => {
        throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
      }
    )
    const nodeFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json(SESSION_PAYLOAD)
    )
    setMainHttpClient({ fetch: chromiumFetch, proxySession: () => null })
    vi.stubGlobal('fetch', nodeFetch)

    const session = await exchangeOrcaCloudAuthCode(fixtureConfig(), EXCHANGE_ARGS)

    expect(session.accessToken).toBe('access-fixture')
    expect(chromiumFetch).toHaveBeenCalledTimes(1)
    expect(nodeFetch).toHaveBeenCalledTimes(1)
    const [url, init] = nodeFetch.mock.calls[0]
    expect(url).toBe(`${AUTH_ORIGIN}/v1/desktop/auth/session`)
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('error')
    expect(init?.credentials).toBeUndefined()
    expect(init?.cache).toBeUndefined()
  })

  it.each([
    {
      label: 'HTTP 401 JSON rejection',
      makeResponse: () =>
        Response.json(
          { error: 'invalid_grant' },
          { status: 401, headers: { 'content-type': 'application/json' } }
        ),
      status: 401,
      errorCode: 'invalid_grant'
    },
    {
      label: 'HTTP 503 HTML gateway error',
      makeResponse: () =>
        new Response('<html>unavailable</html>', {
          status: 503,
          headers: { 'content-type': 'text/html' }
        }),
      status: 503,
      errorCode: undefined
    }
  ])('does not retry on $label', async ({ makeResponse, status, errorCode }) => {
    const chromiumFetch = vi.fn(async () => makeResponse())
    const nodeFetch = vi.fn(async () => Response.json(SESSION_PAYLOAD))
    setMainHttpClient({ fetch: chromiumFetch, proxySession: () => null })
    vi.stubGlobal('fetch', nodeFetch)

    let caught: unknown
    try {
      await exchangeOrcaCloudAuthCode(fixtureConfig(), EXCHANGE_ARGS)
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(OrcaCloudRequestError)
    if (!(caught instanceof OrcaCloudRequestError)) {
      throw new Error('Expected OrcaCloudRequestError')
    }
    expect(caught.statusCode).toBe(status)
    expect(caught.errorCode).toBe(errorCode)
    expect(chromiumFetch).toHaveBeenCalledTimes(1)
    expect(nodeFetch).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: 'Chromium certificate error',
      primaryError: new Error('net::ERR_CERT_AUTHORITY_INVALID'),
      fallbackError: new TypeError('fetch failed', {
        cause: Object.assign(new Error('self-signed certificate in certificate chain'), {
          code: 'SELF_SIGNED_CERT_IN_CHAIN'
        })
      }),
      expected:
        'Could not verify the security certificate for auth.example.test (net::ERR_CERT_AUTHORITY_INVALID). Check VPN, corporate proxy or HTTPS-filtering software.'
    },
    {
      label: 'Node certificate cause when Chromium gives a generic error',
      primaryError: new TypeError('Failed to fetch'),
      fallbackError: new TypeError('fetch failed', {
        cause: Object.assign(new Error('unable to verify the first certificate'), {
          code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
        })
      }),
      expected:
        'Could not verify the security certificate for auth.example.test (UNABLE_TO_VERIFY_LEAF_SIGNATURE). Check VPN, corporate proxy or HTTPS-filtering software.'
    },
    {
      label: 'Node AggregateError cause code',
      primaryError: new TypeError('Failed to fetch'),
      fallbackError: new TypeError('fetch failed', {
        cause: new AggregateError(
          [Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
          'all connection attempts failed'
        )
      }),
      expected:
        'Could not reach auth.example.test (ECONNREFUSED). Check your proxy, VPN or firewall settings.'
    },
    {
      label: 'DNS failure',
      primaryError: new Error('net::ERR_NAME_NOT_RESOLVED'),
      fallbackError: new TypeError('fetch failed', {
        cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
      }),
      expected:
        'Could not resolve auth.example.test (net::ERR_NAME_NOT_RESOLVED). Check your DNS or internet connection.'
    },
    {
      label: 'timeout',
      primaryError: new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      fallbackError: new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      expected:
        'Timed out connecting to auth.example.test (TimeoutError). Check your network or proxy settings.'
    },
    {
      label: 'unexpected redirect',
      primaryError: new TypeError('Failed to fetch'),
      fallbackError: new TypeError('fetch failed', { cause: new Error('unexpected redirect') }),
      expected:
        'Request to auth.example.test was redirected unexpectedly. Check for a captive portal or intercepting proxy.'
    }
  ])(
    'reports the real error code when both attempts fail ($label)',
    async ({ primaryError, fallbackError, expected }) => {
      const chromiumFetch = vi.fn(async () => {
        throw primaryError
      })
      const nodeFetch = vi.fn(async () => {
        throw fallbackError
      })
      setMainHttpClient({ fetch: chromiumFetch, proxySession: () => null })
      vi.stubGlobal('fetch', nodeFetch)

      await expect(exchangeOrcaCloudAuthCode(fixtureConfig(), EXCHANGE_ARGS)).rejects.toThrow(
        expected
      )
      expect(chromiumFetch).toHaveBeenCalledTimes(1)
      expect(nodeFetch).toHaveBeenCalledTimes(1)
    }
  )
})
