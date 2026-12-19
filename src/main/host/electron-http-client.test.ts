import { Readable, Writable } from 'node:stream'
import { session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type CapturedCall = { url: string; credentials?: RequestCredentials; auth: string | null }
type FakeSession = {
  calls: CapturedCall[]
  setProxy: (config: unknown) => Promise<void>
  resolveProxy: (url: string) => Promise<string>
  fetch: (url: string, init?: RequestInit) => Promise<Response>
}

const nativeCalls: CapturedCall[] = []

function makeFakeSession(): FakeSession {
  const calls: CapturedCall[] = []
  return {
    calls,
    setProxy: async () => {},
    resolveProxy: async () => 'DIRECT',
    fetch: async (url, init) => {
      calls.push({
        url,
        credentials: init?.credentials,
        auth: new Headers(init?.headers).get('authorization')
      })
      return new Response('{}', { status: 200 })
    }
  }
}

const partitions = new Map<string, FakeSession>()
let defaultSession = makeFakeSession()

vi.mock('electron', () => ({
  session: {
    get defaultSession() {
      return defaultSession
    },
    fromPartition(name: string) {
      let existing = partitions.get(name)
      if (!existing) {
        existing = makeFakeSession()
        partitions.set(name, existing)
      }
      return existing
    }
  },
  net: {
    request(options: { url: string; credentials?: RequestCredentials }) {
      const headers = new Headers()
      const req = Object.assign(
        new Writable({
          write(_chunk, _enc, cb) {
            cb()
          }
        }),
        {
          setHeader: (name: string, value: string) => headers.set(name, value),
          abort: () => {}
        }
      )
      req.on('finish', () => {
        nativeCalls.push({
          url: options.url,
          credentials: options.credentials,
          auth: headers.get('authorization')
        })
        const response = Object.assign(Readable.from(['{}']), {
          statusCode: 200,
          statusMessage: 'OK',
          headers: { 'content-type': 'application/json' }
        })
        req.emit('response', response)
      })
      return req
    }
  }
}))

import { setElectronProxyCredentialsForSession } from '../network/electron-proxy-credentials'
import { applyProxySettingsToSession } from '../network/proxy-settings'
import { electronHttpClient } from './electron-http-client'

const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy'
] as const

describe('electronHttpClient cookie isolation', () => {
  beforeEach(() => {
    for (const key of PROXY_ENV_KEYS) {
      vi.stubEnv(key, '')
    }
    defaultSession = makeFakeSession()
    partitions.clear()
    nativeCalls.length = 0
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    setElectronProxyCredentialsForSession(session.defaultSession, null)
  })

  it('forces credentials: omit on default-session fetch (direct and proxy-login) and fetchThroughProxy', async () => {
    await electronHttpClient.fetch('https://teamcity.example/app/mcp', {
      method: 'POST',
      credentials: 'include',
      headers: { Authorization: 'Bearer tc-token' },
      body: '{}'
    })
    expect(defaultSession.calls).toEqual([
      { url: 'https://teamcity.example/app/mcp', credentials: 'omit', auth: 'Bearer tc-token' }
    ])

    await applyProxySettingsToSession(session.defaultSession, {}, { env: {} })
    setElectronProxyCredentialsForSession(session.defaultSession, {
      host: 'proxy.example',
      port: 8080,
      username: 'u',
      password: 'p'
    })
    await electronHttpClient.fetch('https://teamcity.example/app/mcp', {
      method: 'POST',
      credentials: 'include',
      headers: { Authorization: 'Bearer tc-token' },
      body: '{}'
    })
    expect(nativeCalls).toEqual([
      { url: 'https://teamcity.example/app/mcp', credentials: 'omit', auth: 'Bearer tc-token' }
    ])

    await electronHttpClient.fetchThroughProxy!(
      { httpProxyUrl: 'http://127.0.0.1:8080' },
      'https://teamcity.example/app/mcp',
      { method: 'POST', credentials: 'include', headers: { Authorization: 'Bearer tc-token' } }
    )
    const proxyPartitions = [...partitions.values()]
    expect(proxyPartitions).toHaveLength(1)
    expect(proxyPartitions[0].calls).toEqual([
      { url: 'https://teamcity.example/app/mcp', credentials: 'omit', auth: 'Bearer tc-token' }
    ])
  })

  it('blocks both routes when a login is rejected during proxy setup', async () => {
    let rejected = false
    const beforeSend = () => {
      if (rejected) {
        throw new Error('rejected login')
      }
    }
    const proxy = { httpProxyUrl: 'http://127.0.0.1:8080' }
    const url = 'https://provider.invalid/usage'
    const ready = applyProxySettingsToSession(session.defaultSession, proxy)
    const direct = electronHttpClient.fetch(url, { beforeSend })
    const account = electronHttpClient.fetchThroughProxy!(proxy, url, { beforeSend })
    rejected = true
    await Promise.all([
      ready,
      expect(direct).rejects.toThrow('rejected login'),
      expect(account).rejects.toThrow('rejected login')
    ])
    expect(defaultSession.calls).toEqual([])
    expect([...partitions.values()].flatMap((partition) => partition.calls)).toEqual([])
    expect(nativeCalls).toEqual([])
  })

  it('preserves caller credentials on isolated fetchFromPartition sessions', async () => {
    await electronHttpClient.fetchFromPartition!(
      'orca-cursor-rate-limit-fetch',
      'https://cursor.com/api/usage',
      { credentials: 'include' }
    )
    expect(partitions.get('orca-cursor-rate-limit-fetch')?.calls).toEqual([
      { url: 'https://cursor.com/api/usage', credentials: 'include', auth: null }
    ])

    await electronHttpClient.fetchFromPartition!(
      'orca-cursor-rate-limit-fetch-proxy',
      'https://cursor.com/api/usage',
      { credentials: 'include' },
      { httpProxyUrl: 'http://u:p@proxy.example:8080' }
    )
    expect(nativeCalls).toEqual([
      { url: 'https://cursor.com/api/usage', credentials: 'include', auth: null }
    ])
  })
})
