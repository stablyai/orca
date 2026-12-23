import { Readable, Writable } from 'node:stream'
import { session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type CapturedCall = { url: string; credentials?: RequestCredentials; auth: string | null }
type FakeSession = {
  calls: CapturedCall[]
  proxyConfigs: { mode?: string; proxyRules?: string; proxyBypassRules?: string }[]
  setProxy: (config: {
    mode?: string
    proxyRules?: string
    proxyBypassRules?: string
  }) => Promise<void>
  resolveProxy: (url: string) => Promise<string>
  fetch: (url: string, init?: RequestInit) => Promise<Response>
}

const nativeCalls: CapturedCall[] = []

function makeFakeSession(): FakeSession {
  const calls: CapturedCall[] = []
  const proxyConfigs: FakeSession['proxyConfigs'] = []
  return {
    calls,
    proxyConfigs,
    setProxy: async (config) => {
      proxyConfigs.push(config)
    },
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

  it('routes fetchDirect through a dedicated direct partition with credentials: omit', async () => {
    await electronHttpClient.fetchDirect!('https://api.anthropic.com/api/oauth/usage', {
      credentials: 'include',
      headers: { Authorization: 'Bearer claude-token' }
    })
    await electronHttpClient.fetchDirect!('https://api.anthropic.com/api/oauth/usage', {
      credentials: 'include'
    })
    const directPartition = partitions.get('orca-proxy-direct')
    expect(directPartition?.proxyConfigs).toEqual([{ mode: 'direct' }])
    expect(directPartition?.calls).toEqual([
      {
        url: 'https://api.anthropic.com/api/oauth/usage',
        credentials: 'omit',
        auth: 'Bearer claude-token'
      },
      {
        url: 'https://api.anthropic.com/api/oauth/usage',
        credentials: 'omit',
        auth: null
      }
    ])
    expect(defaultSession.calls).toEqual([])
  })

  it('expands NO_PROXY bare hosts for Chromium only when bypassRuleStyle is no-proxy', async () => {
    await electronHttpClient.fetchThroughProxy!(
      { httpProxyUrl: 'http://127.0.0.1:8080', httpProxyBypassRules: 'anthropic.com;claude.ai' },
      'https://api.anthropic.com/api/oauth/usage',
      undefined,
      { bypassRuleStyle: 'no-proxy' }
    )
    await electronHttpClient.fetchThroughProxy!(
      { httpProxyUrl: 'http://127.0.0.1:8080', httpProxyBypassRules: 'anthropic.com;claude.ai' },
      'https://api.anthropic.com/api/oauth/usage'
    )
    const configs = [...partitions.values()].map((p) => p.proxyConfigs)
    expect(configs).toEqual([
      [
        {
          mode: 'fixed_servers',
          proxyRules: 'http://127.0.0.1:8080',
          proxyBypassRules: 'anthropic.com;*.anthropic.com;claude.ai;*.claude.ai'
        }
      ],
      [
        {
          mode: 'fixed_servers',
          proxyRules: 'http://127.0.0.1:8080',
          proxyBypassRules: 'anthropic.com;claude.ai'
        }
      ]
    ])

    // Long NO_PROXY lists (~2.5 KB) must be capped before expansion so trailing hosts are not truncated.
    partitions.clear()
    const longNoProxy = [
      ...Array.from(
        { length: 90 },
        (_, i) => `svc${String(i).padStart(3, '0')}.corp.internal.example`
      ),
      'anthropic.com',
      'claude.ai'
    ].join(',')
    expect(longNoProxy.length).toBeGreaterThan(2200)
    expect(longNoProxy.length).toBeLessThan(4096)
    await electronHttpClient.fetchThroughProxy!(
      { httpProxyUrl: 'http://127.0.0.1:8080', httpProxyBypassRules: longNoProxy },
      'https://api.anthropic.com/api/oauth/usage',
      undefined,
      { bypassRuleStyle: 'no-proxy' }
    )
    const appliedConfig = [...partitions.values()][0]?.proxyConfigs[0]
    expect((appliedConfig?.proxyBypassRules ?? '').length).toBeGreaterThan(4096)
    expect(appliedConfig?.proxyBypassRules).toContain(
      ';anthropic.com;*.anthropic.com;claude.ai;*.claude.ai'
    )
  })
})
