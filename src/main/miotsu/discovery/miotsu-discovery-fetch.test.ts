import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_DISCOVERY_MANIFEST_BYTES } from '../../../shared/saelix-connect/discovery-manifest'
import { fetchMiotsuManifest, type MiotsuDiscoveryTransport } from './miotsu-discovery-fetch'

const MANIFEST = readFileSync(
  path.join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'shared',
    'saelix-connect',
    '__fixtures__',
    'valid',
    'discovery-manifest.json'
  ),
  'utf8'
)
const PUBLIC_ADDRESS = '93.184.216.34'
const MANIFEST_URL = 'https://miotsu.example.test/.well-known/saelix-connect'

type RequestRecord = {
  url: string
  init: RequestInit
  addresses: readonly string[]
}

type FakeTransport = MiotsuDiscoveryTransport & {
  requests: RequestRecord[]
  resolveCalls: number
}

function jsonResponse(body = MANIFEST, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers }
  })
}

function redirectResponse(location: string): Response {
  return new Response(null, { status: 302, headers: { location } })
}

function fakeTransport(
  handler: (url: string, init: RequestInit, addresses: readonly string[]) => Promise<Response>,
  resolve: (hostname: string) => readonly string[] = () => [PUBLIC_ADDRESS]
): FakeTransport {
  const fake: FakeTransport = {
    requests: [],
    resolveCalls: 0,
    async resolve(hostname) {
      fake.resolveCalls += 1
      return resolve(hostname)
    },
    async request(url, init, addresses) {
      fake.requests.push({ url, init, addresses })
      return handler(url, init, addresses)
    }
  }
  return fake
}

function fetchFrom(
  transport: MiotsuDiscoveryTransport,
  overrides: Partial<Parameters<typeof fetchMiotsuManifest>[0]> = {}
) {
  return fetchMiotsuManifest({
    baseUrl: 'https://miotsu.example.test',
    transport,
    ...overrides
  })
}

afterEach(() => vi.unstubAllEnvs())

describe('miotsu discovery fetch', () => {
  it('fetches a valid manifest without a credential', async () => {
    const transport = fakeTransport(async () => jsonResponse())
    const result = await fetchFrom(transport)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.manifestOrigin).toBe('https://miotsu.example.test')
    expect(result.text).toContain('"protocol": "saelix-connect"')
    expect(result.redirects).toEqual([])
    expect(result.pinnedAddresses).toEqual({ 'miotsu.example.test': [PUBLIC_ADDRESS] })
    const headers = new Headers(transport.requests[0]?.init.headers)
    expect(headers.has('authorization')).toBe(false)
    expect(headers.has('x-api-key')).toBe(false)
    expect(headers.has('cookie')).toBe(false)
    expect(transport.requests[0]?.init.redirect).toBe('manual')
    expect(transport.requests[0]?.addresses).toEqual([PUBLIC_ADDRESS])
  })

  it('follows three redirects and refuses the fourth', async () => {
    const transport = fakeTransport(async () => redirectResponse('/next'))
    const result = await fetchFrom(transport)
    expect(result).toMatchObject({ ok: false, error: { code: 'manifest_redirect_limit' } })
    expect(transport.requests).toHaveLength(4)
  })

  it('returns a redirect confirmation and fetches a public target only when confirmed', async () => {
    const crossOrigin = 'https://api.example.test/.well-known/saelix-connect'
    const transport = fakeTransport(async (url) =>
      url === MANIFEST_URL ? redirectResponse(crossOrigin) : jsonResponse()
    )
    expect(await fetchFrom(transport)).toMatchObject({
      ok: false,
      confirmation: { kind: 'redirect_origin', origin: 'https://api.example.test' }
    })
    expect(transport.requests).toHaveLength(1)
    expect(transport.resolveCalls).toBe(1)
    expect(
      await fetchFrom(transport, { confirmedRedirectOrigins: ['https://api.example.test'] })
    ).toMatchObject({ ok: true, manifestOrigin: 'https://api.example.test' })
  })

  it('refuses a confirmed redirect to a private address', async () => {
    const privateOrigin = 'https://192.168.1.10'
    const makeTransport = () =>
      fakeTransport(
        async (url) =>
          url === MANIFEST_URL
            ? redirectResponse(`${privateOrigin}/.well-known/saelix-connect`)
            : jsonResponse(),
        (hostname) => (hostname === '192.168.1.10' ? ['192.168.1.10'] : [PUBLIC_ADDRESS])
      )
    const unconfirmed = makeTransport()
    expect(await fetchFrom(unconfirmed)).toMatchObject({
      ok: false,
      confirmation: { kind: 'redirect_origin', origin: privateOrigin }
    })
    expect(unconfirmed.requests).toHaveLength(1)

    const confirmed = makeTransport()
    expect(await fetchFrom(confirmed, { confirmedRedirectOrigins: [privateOrigin] })).toMatchObject(
      {
        ok: false,
        error: { code: 'manifest_redirect_address_rejected' }
      }
    )
    expect(confirmed.requests).toHaveLength(1)
  })

  it('refuses a private second redirect even when both origins are confirmed', async () => {
    const middleOrigin = 'https://api.example.test'
    const privateOrigin = 'https://192.168.1.10'
    const transport = fakeTransport(
      async (url) => {
        if (url === MANIFEST_URL) {
          return redirectResponse(`${middleOrigin}/.well-known/saelix-connect`)
        }
        if (url.startsWith(middleOrigin)) {
          return redirectResponse(`${privateOrigin}/.well-known/saelix-connect`)
        }
        return jsonResponse()
      },
      (hostname) => (hostname === '192.168.1.10' ? ['192.168.1.10'] : [PUBLIC_ADDRESS])
    )
    expect(
      await fetchFrom(transport, {
        confirmedRedirectOrigins: [middleOrigin, privateOrigin]
      })
    ).toMatchObject({
      ok: false,
      error: { code: 'manifest_redirect_address_rejected' }
    })
    expect(transport.requests).toHaveLength(2)
  })

  it.each(['64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '2002:a9fe:a9fe::1', 'fec0::1', '168.63.129.16'])(
    'refuses %s even inside a confirmed redirect origin',
    async (address) => {
      const target = 'https://blocked.example.test'
      const transport = fakeTransport(
        async (url) =>
          url === MANIFEST_URL
            ? redirectResponse(`${target}/.well-known/saelix-connect`)
            : jsonResponse(),
        (hostname) => (hostname === 'blocked.example.test' ? [address] : [PUBLIC_ADDRESS])
      )
      expect(await fetchFrom(transport, { confirmedRedirectOrigins: [target] })).toMatchObject({
        ok: false,
        error: { code: 'manifest_redirect_address_rejected' }
      })
      expect(transport.requests).toHaveLength(1)
    }
  )

  it('resolves each host once and reuses the pinned address across redirects', async () => {
    const transport = fakeTransport(
      async (url) =>
        url.endsWith('/.well-known/saelix-connect') ? redirectResponse('/next') : jsonResponse(),
      (hostname) => (hostname === 'rebind.example' ? [PUBLIC_ADDRESS] : ['127.0.0.1'])
    )
    const result = await fetchFrom(transport, { baseUrl: 'https://rebind.example' })
    expect(result.ok).toBe(true)
    expect(transport.resolveCalls).toBe(1)
    expect(transport.requests).toHaveLength(2)
    expect(transport.requests[1]?.addresses).toEqual([PUBLIC_ADDRESS])
  })

  it('uses one time budget for the whole redirect chain', async () => {
    let clock = 0
    const transport = fakeTransport(async (url) => {
      clock += 6_000
      return url === MANIFEST_URL ? redirectResponse('/r1') : redirectResponse('/r2')
    })
    expect(
      await fetchFrom(transport, { requestTimeoutMs: 10_000, nowMs: () => clock })
    ).toMatchObject({ ok: false, error: { code: 'discovery_unreachable' } })
    expect(transport.requests).toHaveLength(2)
  })

  it('refuses discovery when the process disables certificate validation', async () => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
    const transport = fakeTransport(async () => jsonResponse())
    expect(await fetchFrom(transport)).toMatchObject({
      ok: false,
      error: { code: 'tls_untrusted' }
    })
    expect(transport.requests).toHaveLength(0)
    expect(transport.resolveCalls).toBe(0)
  })

  it('refuses a public hostname that resolves to loopback', async () => {
    const transport = fakeTransport(
      async () => jsonResponse(),
      () => ['127.0.0.1']
    )
    expect(await fetchFrom(transport, { baseUrl: 'https://rebind.example' })).toMatchObject({
      ok: false,
      error: { code: 'manifest_redirect_address_rejected' }
    })
  })

  it('refuses a public hostname that resolves to a private address', async () => {
    const transport = fakeTransport(
      async () => jsonResponse(),
      () => ['192.168.1.10']
    )
    expect(await fetchFrom(transport, { baseUrl: 'https://rebind.example' })).toMatchObject({
      ok: false,
      error: { code: 'manifest_redirect_address_rejected' }
    })
  })

  it('allows a user-entered literal private address', async () => {
    const transport = fakeTransport(
      async () => jsonResponse(),
      () => ['192.168.1.10']
    )
    expect(await fetchFrom(transport, { baseUrl: 'https://192.168.1.10' })).toMatchObject({
      ok: true,
      manifestOrigin: 'https://192.168.1.10'
    })
  })

  it('allows loopback HTTP only when the connection setting enables it', async () => {
    const transport = fakeTransport(
      async () => jsonResponse(),
      () => ['127.0.0.1']
    )
    expect(await fetchFrom(transport, { baseUrl: 'http://127.0.0.1:8080' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_base_url' }
    })
    expect(
      await fetchFrom(transport, { baseUrl: 'http://127.0.0.1:8080', allowLoopbackHttp: true })
    ).toMatchObject({ ok: true, manifestOrigin: 'http://127.0.0.1:8080' })
  })

  it('rejects a body over the manifest byte cap', async () => {
    const transport = fakeTransport(async () =>
      jsonResponse('x'.repeat(MAX_DISCOVERY_MANIFEST_BYTES + 1))
    )
    expect(await fetchFrom(transport)).toMatchObject({
      ok: false,
      error: { code: 'manifest_too_large' }
    })
  })

  it('rejects a non-JSON content type without parsing the body', async () => {
    const transport = fakeTransport(async () =>
      jsonResponse('{"protocol":"saelix-connect"}', { 'content-type': 'text/plain' })
    )
    expect(await fetchFrom(transport)).toMatchObject({
      ok: false,
      error: { code: 'manifest_not_json' }
    })
  })

  it('maps a certificate failure to tls_untrusted', async () => {
    const transport = fakeTransport(async () => {
      throw Object.assign(new Error('self signed certificate'), {
        code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
      })
    })
    expect(await fetchFrom(transport)).toMatchObject({
      ok: false,
      error: { code: 'tls_untrusted' }
    })
  })

  it('maps 404 and 5xx to their consumer results', async () => {
    expect(
      await fetchFrom(fakeTransport(async () => new Response(null, { status: 404 })))
    ).toMatchObject({ ok: false, error: { code: 'not_a_saelix_connect_instance' } })
    expect(
      await fetchFrom(fakeTransport(async () => new Response(null, { status: 503 })))
    ).toMatchObject({ ok: false, error: { code: 'discovery_unavailable' } })
  })
})
