import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { exchangeOrcaCloudAuthCode, OrcaCloudRequestError } from './profile-cloud-client'
import {
  classifyTransportFailure,
  collectErrorFacts,
  describeOrcaCloudTransportError,
  OrcaCloudTransportError,
  toOrcaCloudTransportError,
  type OrcaCloudTransportFailure
} from './profile-cloud-transport'

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))

vi.mock('../../network/main-session-fetch', () => ({ mainSessionFetch: fetchMock }))

function configFor(): OrcaCloudAuthConfig {
  const base = 'https://login.onorca.dev'
  return {
    apiBaseUrl: base,
    authorizeEndpoint: `${base}/v1/desktop/auth/authorize`,
    sessionEndpoint: `${base}/v1/desktop/auth/session`,
    refreshEndpoint: `${base}/v1/desktop/auth/refresh`,
    capabilitiesEndpoint: `${base}/v1/desktop/auth/capabilities`,
    profileEndpoint: `${base}/v1/desktop/auth/profile`,
    orgEndpoint: `${base}/v1/desktop/auth/org`,
    logoutEndpoint: `${base}/v1/desktop/auth/logout`,
    relayTokenEndpoint: `${base}/v1/desktop/auth/relay-token`,
    connectorTokenEndpoint: `${base}/v1/desktop/auth/connector-token`,
    relayDirectorUrl: 'https://relay.onorca.dev',
    clientId: 'orca-desktop',
    scope: 'openid profile email offline_access'
  }
}

function undiciError(message: string, code?: string): TypeError {
  const inner = new Error(message)
  if (code) {
    Object.assign(inner, { code })
  }
  return new TypeError('fetch failed', { cause: inner })
}

const cases: { label: string; error: unknown; failure: OrcaCloudTransportFailure }[] = [
  {
    label: 'undici DNS lookup failure',
    error: undiciError('getaddrinfo ENOTFOUND login.onorca.dev', 'ENOTFOUND'),
    failure: 'dns'
  },
  {
    label: 'undici socket close mid-exchange',
    error: undiciError('other side closed', 'UND_ERR_SOCKET'),
    failure: 'connection-lost'
  },
  {
    label: 'undici redirect refusal',
    error: undiciError('unexpected redirect'),
    failure: 'redirect'
  },
  {
    label: 'Chromium redirect refusal',
    error: new Error("Attempted to redirect, but redirect policy was 'error'"),
    failure: 'redirect'
  },
  {
    label: 'Chromium empty response after socket death',
    error: new Error('net::ERR_EMPTY_RESPONSE'),
    failure: 'connection-lost'
  },
  {
    label: 'Chromium name resolution failure',
    error: new Error('net::ERR_NAME_NOT_RESOLVED'),
    failure: 'dns'
  },
  {
    label: 'intercepted TLS chain',
    error: new Error('net::ERR_CERT_AUTHORITY_INVALID'),
    failure: 'tls'
  },
  {
    label: 'expired certificate from a skewed clock',
    error: undiciError('certificate has expired', 'CERT_HAS_EXPIRED'),
    failure: 'tls'
  },
  {
    label: 'proxy tunnel refusal',
    error: new Error('net::ERR_TUNNEL_CONNECTION_FAILED'),
    failure: 'proxy'
  },
  {
    label: 'disconnected network',
    error: new Error('net::ERR_INTERNET_DISCONNECTED'),
    failure: 'offline'
  },
  {
    label: 'connection refused',
    error: undiciError('connect ECONNREFUSED 127.0.0.1:443', 'ECONNREFUSED'),
    failure: 'connection-lost'
  },
  {
    label: 'request timeout signal',
    error: new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    failure: 'timeout'
  },
  {
    label: 'Chromium abort from the timeout signal',
    error: new Error('net::ERR_ABORTED'),
    failure: 'timeout'
  },
  {
    label: 'unrecognized transport failure',
    error: new Error('net::ERR_FAILED'),
    failure: 'unknown'
  }
]

describe('Orca cloud transport failure classification', () => {
  for (const { label, error, failure } of cases) {
    it(`classifies ${label} as ${failure}`, () => {
      expect(classifyTransportFailure(collectErrorFacts(error))).toBe(failure)
      const wrapped = toOrcaCloudTransportError(error)
      expect(wrapped).toBeInstanceOf(OrcaCloudTransportError)
      expect(wrapped.category).toBe(failure)
      expect(wrapped.failure).toBe(failure)
      expect(wrapped.cause).toBe(error)
      expect(wrapped.message).toContain(`orca_cloud_transport_${failure}:`)
      expect(wrapped.detail.length).toBeLessThanOrEqual(200)
    })
  }

  it('bounds the cause-chain walk and caps detail length', () => {
    let error: Error = new Error('x'.repeat(500))
    for (let index = 0; index < 8; index += 1) {
      error = new TypeError('fetch failed', { cause: error })
    }
    const facts = collectErrorFacts(error)
    expect(facts.details.length).toBeLessThanOrEqual(5)
    expect(toOrcaCloudTransportError(error).detail.length).toBeLessThanOrEqual(200)
  })

  it('strips URL queries from detail', () => {
    const wrapped = toOrcaCloudTransportError(
      new Error('net::ERR_FAILED https://login.onorca.dev/session?code=secret-code-value')
    )
    expect(wrapped.detail).not.toContain('secret-code-value')
  })

  it('strips URL userinfo credentials from detail and described chain', () => {
    const wrapped = toOrcaCloudTransportError(
      new Error(
        'fetch failed https://dummyuser:secret-password@example.invalid/session?code=secret-code-value'
      )
    )
    expect(wrapped.detail).not.toContain('secret-password')
    expect(wrapped.detail).not.toContain('dummyuser')
    expect(wrapped.detail).not.toContain('secret-code-value')
    expect(describeOrcaCloudTransportError(wrapped)).not.toContain('secret-password')
  })
})

describe('Orca cloud auth code exchange transport failures', () => {
  beforeEach(() => {
    fetchMock.mockReset()
  })

  it('surfaces category and detail once, without echoing code or verifier', async () => {
    const failure = undiciError('getaddrinfo ENOTFOUND login.onorca.dev', 'ENOTFOUND')
    fetchMock.mockRejectedValue(failure)

    const thrown = await exchangeOrcaCloudAuthCode(configFor(), {
      code: 'secret-authorization-code',
      codeVerifier: 'secret-code-verifier',
      nonce: 'secret-nonce',
      redirectUri: 'http://127.0.0.1:4100/auth/callback',
      state: 'secret-state',
      localProfileId: 'local-default'
    }).catch((caught: unknown) => caught)

    expect(thrown).toBeInstanceOf(OrcaCloudTransportError)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed by the toBeInstanceOf assertion directly above.
    const error = thrown as OrcaCloudTransportError
    expect(error.category).toBe('dns')
    expect(error.message).toContain('orca_cloud_transport_dns:')
    expect(error.detail).toContain('ENOTFOUND')
    expect(error.cause).toBe(failure)
    for (const secret of [
      'secret-authorization-code',
      'secret-code-verifier',
      'secret-nonce',
      'secret-state'
    ]) {
      expect(error.message).not.toContain(secret)
      expect(error.detail).not.toContain(secret)
    }
    // Single-use code: exactly one attempt, with the security invariants intact.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://login.onorca.dev/v1/desktop/auth/session',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        signal: expect.any(AbortSignal)
      })
    )
  })

  it('classifies a response-body transport failure instead of leaking the raw message', async () => {
    const inner = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
    const bodyFailure = new TypeError('terminated', { cause: inner })
    const response = new Response('stream that dies mid-body', {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
    Object.defineProperty(response, 'text', {
      value: vi.fn(async () => {
        throw bodyFailure
      })
    })
    fetchMock.mockResolvedValue(response)

    const thrown = await exchangeOrcaCloudAuthCode(configFor(), {
      code: 'secret-authorization-code',
      codeVerifier: 'secret-code-verifier',
      nonce: 'secret-nonce',
      redirectUri: 'http://127.0.0.1:4100/auth/callback',
      state: 'secret-state',
      localProfileId: 'local-default'
    }).catch((caught: unknown) => caught)

    expect(thrown).toBeInstanceOf(OrcaCloudTransportError)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed by the toBeInstanceOf assertion directly above.
    const error = thrown as OrcaCloudTransportError
    expect(error.category).toBe('connection-lost')
    expect(error.message).toContain('orca_cloud_transport_connection-lost:')
    expect(error.detail).toContain('ECONNRESET')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('still maps non-OK HTTP responses to OrcaCloudRequestError', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'invalid_grant' }, { status: 400 }))

    const thrown = await exchangeOrcaCloudAuthCode(configFor(), {
      code: 'secret-authorization-code',
      codeVerifier: 'secret-code-verifier',
      nonce: 'secret-nonce',
      redirectUri: 'http://127.0.0.1:4100/auth/callback',
      state: 'secret-state',
      localProfileId: 'local-default'
    }).catch((caught: unknown) => caught)

    expect(thrown).toBeInstanceOf(OrcaCloudRequestError)
    expect(thrown).not.toBeInstanceOf(OrcaCloudTransportError)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed by the toBeInstanceOf assertion directly above.
    const requestError = thrown as OrcaCloudRequestError
    expect(requestError.statusCode).toBe(400)
    expect(requestError.errorCode).toBe('invalid_grant')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps a request error when a non-OK response loses its error body', async () => {
    const response = new Response('stream that dies mid-body', {
      status: 401,
      headers: { 'content-type': 'application/json' }
    })
    Object.defineProperty(response, 'text', {
      value: vi.fn(async () => {
        throw new TypeError('terminated')
      })
    })
    fetchMock.mockResolvedValue(response)

    const thrown = await exchangeOrcaCloudAuthCode(configFor(), {
      code: 'c',
      codeVerifier: 'v',
      nonce: 'n',
      redirectUri: 'http://127.0.0.1:4100/auth/callback',
      state: 's',
      localProfileId: 'local-default'
    }).catch((caught: unknown) => caught)

    expect(thrown).toBeInstanceOf(OrcaCloudRequestError)
    expect(thrown).toMatchObject({ statusCode: 401 })
  })

  it('redacts userinfo and queries in a URL with a long hyphenated path', () => {
    const url = `https://user:secret-password@host.test/${'a-'.repeat(20000)}?token=abc`
    const detail = toOrcaCloudTransportError(
      new TypeError(`Request cannot be constructed from ${url}`)
    ).detail
    expect(detail).not.toContain('secret-password')
    expect(detail).not.toContain('token=abc')
    expect(toOrcaCloudTransportError(new Error('x https://u:p@h.test/p')).detail).toBe(
      'x https://[redacted]@h.test/p'
    )
  })
})
