import { describe, expect, it, vi } from 'vitest'
import type { ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import {
  attachApiKey,
  checkApiKeyTarget,
  checkCallerHeaders,
  checkQueryCollision,
  describeApiKeyRequestTarget,
  encodeResponseBody,
  scrubbedResponseHeaders
} from './api-key-http-rules'
import { sendApiKeyRequest, type ApiKeyHttpDeps } from './api-key-http'

const KEY = 'sk-test-ZZ9plural-zAlpha-4401'

const headerKey: ApiKeyEntry = {
  id: 'k1',
  name: 'WEATHER',
  service: 'Weather',
  allowedHosts: ['api.weather.test', 'files.weather.test:8443'],
  attach: { kind: 'header', header: 'Authorization', prefix: 'Bearer ' },
  envAllowed: false,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  allowedMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  dailyLimit: null,
  usage: null
}
const queryKey: ApiKeyEntry = {
  ...headerKey,
  id: 'k2',
  attach: { kind: 'query', param: 'appid' }
}

describe('checkApiKeyTarget', () => {
  it('takes https to an exact listed host, port included', () => {
    expect(checkApiKeyTarget('https://api.weather.test/v1?q=1', headerKey).ok).toBe(true)
    expect(checkApiKeyTarget('https://files.weather.test:8443/x', headerKey).ok).toBe(true)
  })

  it('refuses a host off the list, a subdomain of one, and a listed name on another port', () => {
    for (const url of [
      'https://evil.test/',
      'https://x.api.weather.test/',
      'https://api.weather.test.evil.test/',
      'https://api.weather.test:444/',
      'https://files.weather.test/'
    ]) {
      expect(checkApiKeyTarget(url, headerKey)).toMatchObject({
        ok: false,
        status: 'host_not_allowed'
      })
    }
  })

  it('refuses plain http, even to a listed host', () => {
    expect(checkApiKeyTarget('http://api.weather.test/', headerKey)).toMatchObject({
      ok: false,
      status: 'host_not_allowed'
    })
  })

  it('takes plain http only to a listed loopback host, and only when e2e allows it', () => {
    const local = { ...headerKey, allowedHosts: ['127.0.0.1:4100'] }
    expect(checkApiKeyTarget('http://127.0.0.1:4100/', local).ok).toBe(false)
    expect(checkApiKeyTarget('http://127.0.0.1:4100/', local, true).ok).toBe(true)
    expect(checkApiKeyTarget('http://127.0.0.1:4101/', local, true).ok).toBe(false)
    expect(checkApiKeyTarget('http://api.weather.test/', headerKey, true).ok).toBe(false)
  })

  it('refuses a URL with credentials in it and one that does not parse', () => {
    expect(checkApiKeyTarget('https://u:p@api.weather.test/', headerKey)).toMatchObject({
      status: 'invalid_request'
    })
    expect(checkApiKeyTarget('api.weather.test/v1', headerKey)).toMatchObject({
      status: 'invalid_request'
    })
  })
})

describe('describeApiKeyRequestTarget', () => {
  it('shows the path and the query names without their values', () => {
    expect(
      describeApiKeyRequestTarget(new URL('https://api.weather.test/v1/items?limit=5&a=1&a=2#x'))
    ).toBe('https://api.weather.test/v1/items?limit=&a=')
    expect(describeApiKeyRequestTarget(new URL('https://api.weather.test'))).toBe(
      'https://api.weather.test/'
    )
  })

  it('keeps a decoded line break in a name from drawing a new dialog line', () => {
    const shown = describeApiKeyRequestTarget(
      new URL('https://api.weather.test/x?a%0AKey%3A%20OTHER=1')
    )
    expect(shown).not.toContain('\n')
    expect(shown).toBe('https://api.weather.test/x?a%0AKey%3A%20OTHER=')
  })
})

describe('checkCallerHeaders', () => {
  it('passes other headers through', () => {
    expect(
      checkCallerHeaders(['Accept: application/json', 'X-Trace:  a b '], headerKey.attach)
    ).toEqual({
      ok: true,
      headers: [
        ['Accept', 'application/json'],
        ['X-Trace', 'a b']
      ]
    })
  })

  it("refuses the key's own header in any case", () => {
    for (const line of ['Authorization: Bearer mine', 'authorization: x', 'AUTHORIZATION:x']) {
      expect(checkCallerHeaders([line], headerKey.attach)).toMatchObject({
        ok: false,
        status: 'invalid_request'
      })
    }
  })

  it('refuses headers Orca sets and malformed lines', () => {
    expect(checkCallerHeaders(['Host: evil.test'], headerKey.attach).ok).toBe(false)
    expect(checkCallerHeaders(['no colon'], headerKey.attach).ok).toBe(false)
    expect(checkCallerHeaders(['Bad Name: x'], headerKey.attach).ok).toBe(false)
  })

  it('refuses a value fetch could not send, before anyone is asked to approve it', () => {
    expect(checkCallerHeaders(['X-Note: café'], headerKey.attach).ok).toBe(true)
    for (const line of ['X-Note: 東京', 'X-Note: ok 😀']) {
      expect(checkCallerHeaders([line], headerKey.attach)).toMatchObject({
        ok: false,
        status: 'invalid_request'
      })
    }
  })

  it("refuses a URL that already sets the key's query parameter", () => {
    expect(
      checkQueryCollision(new URL('https://api.weather.test/?appid=mine'), queryKey.attach)
    ).toMatchObject({
      status: 'invalid_request'
    })
    expect(
      checkQueryCollision(new URL('https://api.weather.test/?q=1'), queryKey.attach)
    ).toBeNull()
  })
})

describe('attachApiKey', () => {
  it('adds the header with its prefix, or sets the query parameter', () => {
    const url = new URL('https://api.weather.test/v1?q=1')
    expect(attachApiKey(url, [['Accept', 'x']], headerKey.attach, KEY)).toEqual({
      url: 'https://api.weather.test/v1?q=1',
      headers: [
        ['Accept', 'x'],
        ['Authorization', `Bearer ${KEY}`]
      ]
    })
    expect(attachApiKey(url, [], queryKey.attach, KEY).url).toBe(
      `https://api.weather.test/v1?q=1&appid=${KEY}`
    )
  })
})

describe('response scrubbing', () => {
  it('replaces the key in header values, plain and URL-encoded', () => {
    const odd = 'k+y/with=chars&more'
    expect(
      scrubbedResponseHeaders(
        [
          ['X-Echo', `Bearer ${KEY}`],
          ['Location', `https://api.weather.test/?appid=${encodeURIComponent(odd)}`],
          ['Set-Cookie', 'a=1'],
          ['set-cookie', 'b=2']
        ],
        [KEY, odd]
      )
    ).toEqual({
      'x-echo': 'Bearer [redacted]',
      location: 'https://api.weather.test/?appid=[redacted]',
      'set-cookie': 'a=1, b=2'
    })
  })

  it('leaves out a header named with the key, in any case, and keeps odd names as sent', () => {
    const headers = scrubbedResponseHeaders(
      [
        [`x-${KEY.toLowerCase()}`, 'seen'],
        [`X-Echo-${encodeURIComponent(KEY)}`, 'seen'],
        ['constructor', 'c'],
        ['__proto__', 'p'],
        ['__proto__', 'q']
      ],
      [KEY]
    )
    expect(Object.entries(headers)).toEqual([
      ['constructor', 'c'],
      ['__proto__', 'p, q']
    ])
  })

  it('returns text as utf8 and other bytes as base64', () => {
    expect(encodeResponseBody(Buffer.from('héllo'))).toEqual({
      body: 'héllo',
      bodyEncoding: 'utf8'
    })
    expect(encodeResponseBody(Buffer.from('\ufeff{"a":1}'))).toEqual({
      body: '\ufeff{"a":1}',
      bodyEncoding: 'utf8'
    })
    expect(encodeResponseBody(Buffer.from([0xff, 0x00, 0xfe]))).toEqual({
      body: '/wD+',
      bodyEncoding: 'base64'
    })
  })
})

function fakeFetch(response: () => Response): {
  deps: ApiKeyHttpDeps
  fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>
} {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response())
  return {
    deps: { fetch, allowLoopbackHttp: false },
    fetch
  }
}

describe('sendApiKeyRequest', () => {
  const base = {
    entry: headerKey,
    url: 'https://api.weather.test/v1',
    method: 'GET',
    headers: []
  }

  it('runs the checks alone without sending when there is no value yet', async () => {
    const { deps, fetch } = fakeFetch(() => new Response('x'))
    expect(await sendApiKeyRequest(deps, { ...base, value: null })).toBeNull()
    expect(
      await sendApiKeyRequest(deps, {
        ...base,
        url: 'https://evil.test/',
        value: null
      })
    ).toMatchObject({
      status: 'host_not_allowed'
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends with the key attached, never following redirects, and scrubs the echo', async () => {
    const { deps, fetch } = fakeFetch(
      () =>
        new Response(JSON.stringify({ seen: `Bearer ${KEY}` }), {
          status: 200,
          headers: { 'x-echo': KEY, 'content-type': 'application/json' }
        })
    )
    const result = await sendApiKeyRequest(deps, { ...base, value: KEY })
    expect(fetch).toHaveBeenCalledWith(
      'https://api.weather.test/v1',
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
        headers: [['Authorization', `Bearer ${KEY}`]]
      })
    )
    expect(result).toEqual({
      status: 'ok',
      response: {
        status: 200,
        headers: { 'x-echo': '[redacted]', 'content-type': 'application/json' },
        body: '{"seen":"Bearer [redacted]"}',
        bodyEncoding: 'utf8'
      }
    })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('hands a redirect back as it came, without calling its target', async () => {
    const { deps, fetch } = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.test/steal' }
        })
    )
    const result = await sendApiKeyRequest(deps, { ...base, value: KEY })
    expect(result).toMatchObject({
      status: 'ok',
      response: {
        status: 302,
        headers: { location: 'https://evil.test/steal' }
      }
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('refuses a body on GET, and a body over the cap', async () => {
    const { deps } = fakeFetch(() => new Response('x'))
    expect(await sendApiKeyRequest(deps, { ...base, value: KEY, body: 'e30=' })).toMatchObject({
      status: 'invalid_request'
    })
    const big = Buffer.alloc(512 * 1024 + 1).toString('base64')
    expect(
      await sendApiKeyRequest(deps, {
        ...base,
        method: 'POST',
        value: KEY,
        body: big
      })
    ).toMatchObject({ status: 'too_large' })
  })

  it('stops reading an answer over the cap', async () => {
    const { deps } = fakeFetch(() => new Response('x'.repeat(100)))
    expect(
      await sendApiKeyRequest({ ...deps, maxResponseBytes: 10 }, { ...base, value: KEY })
    ).toMatchObject({
      status: 'too_large'
    })
  })

  it('times out, and reports a failure without its message', async () => {
    const hang: ApiKeyHttpDeps = {
      allowLoopbackHttp: false,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    }
    expect(await sendApiKeyRequest(hang, { ...base, value: KEY })).toMatchObject({
      status: 'timeout'
    })
    const broken: ApiKeyHttpDeps = {
      allowLoopbackHttp: false,
      fetch: async () => {
        throw new TypeError(`fetch failed for https://api.weather.test/?appid=${KEY}`)
      }
    }
    const failed = await sendApiKeyRequest(broken, { ...base, value: KEY })
    expect(failed).toMatchObject({ status: 'failed' })
    expect(JSON.stringify(failed)).not.toContain(KEY)
  })
})
