import { getEventListeners } from 'node:events'
import { Readable, Writable } from 'node:stream'
import { session, type AuthInfo } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type LoginResult = { called: boolean; username?: string; password?: string }

type CapturedNativeRequest = {
  options: {
    url: string
    method?: string
    redirect?: string
  }
  aborted: boolean
  emitLogin: (authInfo: AuthInfo) => LoginResult
  emitRedirect: (
    statusCode: number,
    method: string,
    redirectUrl: string,
    responseHeaders: Record<string, string[]>
  ) => void
  emitResponse: (
    statusCode: number,
    headers?: Record<string, string | string[]>,
    chunks?: string[]
  ) => void
}

type FakeSession = {
  fetch: (url: string, init?: RequestInit) => Promise<Response>
}

function makeFakeSession(): FakeSession {
  return {
    fetch: async (_url, init) => {
      if (init?.redirect === 'manual') {
        throw new Error('Redirect was cancelled')
      }
      return new Response('{}', { status: 200 })
    }
  }
}

let defaultSession = makeFakeSession()
const nativeRequests: CapturedNativeRequest[] = []
let onNativeEnd: ((req: CapturedNativeRequest) => void) | null = null

vi.mock('electron', () => ({
  session: {
    get defaultSession() {
      return defaultSession
    }
  },
  net: {
    request(options: CapturedNativeRequest['options']) {
      const req = Object.assign(
        new Writable({
          write(_chunk, _enc, cb) {
            cb()
          }
        }),
        {
          setHeader: () => {},
          abort: () => {
            captured.aborted = true
          }
        }
      )
      const captured: CapturedNativeRequest = {
        options,
        aborted: false,
        emitLogin(authInfo) {
          let result: LoginResult = { called: false }
          req.emit('login', authInfo, (username?: string, password?: string) => {
            result = { called: true, username, password }
          })
          return result
        },
        emitRedirect(statusCode, method, redirectUrl, responseHeaders) {
          req.emit('redirect', statusCode, method, redirectUrl, responseHeaders)
        },
        emitResponse(
          statusCode,
          responseHeaders = { 'content-type': 'application/json' },
          chunks = ['{}']
        ) {
          const response = Object.assign(Readable.from(chunks.map((chunk) => Buffer.from(chunk))), {
            statusCode,
            statusMessage: 'OK',
            headers: responseHeaders
          })
          req.emit('response', response)
        }
      }
      nativeRequests.push(captured)
      req.on('finish', () => {
        onNativeEnd?.(captured)
      })
      return req
    }
  }
}))

import { setElectronProxyCredentialsForSession } from '../network/electron-proxy-credentials'
import { electronHttpClient } from './electron-http-client'
import { fetchWithElectronManualRedirects } from './electron-manual-redirect-fetch'
import { fetchWithElectronClientRequest } from './electron-client-request-fetch'

const PROXY_AUTH_INFO: AuthInfo = {
  isProxy: true,
  scheme: 'basic',
  host: 'proxy.example',
  port: 8080,
  realm: 'corp'
}

const PROXY_CREDENTIALS = {
  host: 'proxy.example',
  port: 8080,
  username: 'alice',
  password: 'secret'
}

describe('Electron main HTTP manual redirects and proxy authentication', () => {
  beforeEach(() => {
    defaultSession = makeFakeSession()
    nativeRequests.length = 0
    onNativeEnd = null
  })

  afterEach(() => {
    setElectronProxyCredentialsForSession(session.defaultSession, null)
  })

  it('returns manual redirects from electronHttpClient.fetch instead of session.fetch', async () => {
    onNativeEnd = (req) => {
      req.emitRedirect(302, 'GET', 'https://auth.example/callback', {
        location: ['/callback'],
        'set-cookie': ['a=1; Path=/', 'b=2; Path=/']
      })
    }

    const response = await electronHttpClient.fetch('https://auth.example/start', {
      method: 'POST',
      redirect: 'manual',
      body: '{"step":1}'
    })

    expect(nativeRequests[0]?.options.redirect).toBe('manual')
    expect(nativeRequests[0]?.aborted).toBe(true)
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/callback')
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/'])
  })

  it('byte-string-encodes non-Latin-1 header values on manual-redirect responses like net.fetch', async () => {
    onNativeEnd = (req) => {
      req.emitResponse(200, { 'content-type': 'text/plain', 'x-price': '5€' }, ['ok'])
    }

    const response = await electronHttpClient.fetch('https://auth.example/status', {
      redirect: 'manual'
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('x-price')).toBe(Buffer.from('5€', 'utf-8').toString('latin1'))
    expect(await response.text()).toBe('ok')
  })

  it('answers a 407 proxy challenge once in fetchWithElectronClientRequest and detaches the abort listener', async () => {
    setElectronProxyCredentialsForSession(session.defaultSession, PROXY_CREDENTIALS)
    const loginResults: LoginResult[] = []
    onNativeEnd = (req) => {
      loginResults.push(req.emitLogin(PROXY_AUTH_INFO))
      loginResults.push(req.emitLogin(PROXY_AUTH_INFO))
      req.emitRedirect(307, 'POST', 'https://api.example/v2', {})
    }

    const request = new Request('https://api.example/v1', {
      method: 'POST',
      redirect: 'manual',
      body: '{}'
    })

    const response = await fetchWithElectronClientRequest(request, session.defaultSession)

    expect(loginResults).toEqual([
      { called: true, username: 'alice', password: 'secret' },
      { called: true, username: undefined, password: undefined }
    ])
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('https://api.example/v2')
    expect(getEventListeners(request.signal, 'abort')).toHaveLength(0)
  })

  it('answers 407 challenges in fetchWithElectronManualRedirects and aborts the request when the body is cancelled', async () => {
    setElectronProxyCredentialsForSession(session.defaultSession, PROXY_CREDENTIALS)
    let loginResult: LoginResult | null = null
    onNativeEnd = (req) => {
      loginResult = req.emitLogin(PROXY_AUTH_INFO)
      req.emitResponse(200, { 'content-type': 'image/png' }, ['png'])
    }
    const response = await fetchWithElectronManualRedirects(
      'https://clients2.google.com/service/update2/crx'
    )

    expect(loginResult).toEqual({ called: true, username: 'alice', password: 'secret' })
    expect(nativeRequests[0]?.aborted).toBe(false)
    await response.body?.cancel()
    expect(nativeRequests[0]?.aborted).toBe(true)
  })
})
