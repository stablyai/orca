import { RateLimitService } from '../../service/rate-limit-service'
import { fetchInactiveClaudeAccountUsage } from './claude-managed-account-usage'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import type { ClaudeRateLimitFetchOptions } from './claude-usage-fetch-options'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'

const credentials = vi.hoisted(() => ({ accessTokenExpiresAt: 0, token: 'token' }))

vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({
    ...credentials,
    hasRefreshableCredentials: true,
    source: 'credentials-file'
  }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))

vi.mock('../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    copiedLoginIntoSystemDefaultAsync: async () => false,
    accountUsagePreparation: (id: string) => ({
      configDir: join(configDir, id),
      envPatch: {},
      provenance: `profile:${id}`
    })
  })
}))

const managed = vi.hoisted(() => ({ file: '' }))
vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => managed.file
}))

let configDir: string
const realPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function writeSettings(path: string, env: Record<string, string>): void {
  writeFileSync(path, JSON.stringify({ env }))
}

beforeEach(() => {
  credentials.token = 'token'
  credentials.accessTokenExpiresAt = Number.MAX_SAFE_INTEGER
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
  configDir = mkdtempSync(join(tmpdir(), 'orca-claude-usage-proxy-'))
  managed.file = join(configDir, 'managed-settings.json')
  writeSettings(join(configDir, 'settings.json'), {
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost,.internal'
  })
})

afterEach(() => {
  setPlatform(realPlatform)
  vi.unstubAllEnvs()
  setMainHttpClient(null)
  rmSync(configDir, { recursive: true, force: true })
})

async function routedProxies(
  options: Omit<ClaudeRateLimitFetchOptions, 'authPreparation'> = {},
  { runtime, proxyDown }: { runtime?: 'wsl'; proxyDown?: boolean } = {}
): Promise<unknown[]> {
  const routed: unknown[] = []
  const response = (): Response => Response.json({ five_hour: { utilization: 12 } })
  setMainHttpClient({
    fetch: async () => response(),
    fetchThroughProxy: async (proxy) => {
      routed.push(proxy)
      if (proxyDown) {
        throw new TypeError('net::ERR_PROXY_CONNECTION_FAILED')
      }
      return response()
    },
    proxySession: () => null
  })
  const usage = await fetchActiveClaudeRateLimits({
    ...options,
    authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime }
  })
  expect(usage.status).toBe('ok')
  return routed
}

const orcaProxy = { networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:8080' } }

it("routes the usage request through the proxy in the account's settings.json", async () => {
  expect(await routedProxies()).toEqual([
    { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: 'localhost;.internal' }
  ])
  // Claude splits NO_PROXY on whitespace too, so the token must not reach an exempted proxy.
  writeSettings(join(configDir, 'settings.json'), {
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost api.anthropic.com'
  })
  expect(await routedProxies()).toEqual([
    { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: 'localhost;api.anthropic.com' }
  ])
})

it('reads a settings.json saved with a UTF-8 BOM', async () => {
  writeFileSync(
    join(configDir, 'settings.json'),
    `\uFEFF${JSON.stringify({ env: { HTTPS_PROXY: 'http://127.0.0.1:7890' } })}`
  )
  expect(await routedProxies()).toEqual([
    { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: '' }
  ])
})

it('lets the managed settings proxy win, as it does for Claude', async () => {
  writeSettings(managed.file, { HTTPS_PROXY: 'http://10.0.0.1:3128' })
  expect(await routedProxies()).toEqual([
    { httpProxyUrl: 'http://10.0.0.1:3128', httpProxyBypassRules: 'localhost;.internal' }
  ])
})

it('follows the proxy Claude picks over the env Orca launches it with', async () => {
  setPlatform('linux')
  // Orca sets both spellings and Claude reads https_proxy first, so an uppercase-only override loses.
  writeSettings(join(configDir, 'settings.json'), { HTTPS_PROXY: 'http://127.0.0.1:7890' })
  expect(await routedProxies(orcaProxy)).toEqual([])
  writeSettings(join(configDir, 'settings.json'), { https_proxy: 'http://127.0.0.1:7890' })
  expect(await routedProxies(orcaProxy)).toEqual([
    { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: '' }
  ])
  // Claude ignores ALL_PROXY.
  writeSettings(join(configDir, 'settings.json'), { ALL_PROXY: 'http://127.0.0.1:7890' })
  expect(await routedProxies()).toEqual([])
})

it("lets an uppercase settings proxy replace Orca's on Windows, where env names ignore case", async () => {
  setPlatform('win32')
  writeSettings(join(configDir, 'settings.json'), { HTTPS_PROXY: 'http://127.0.0.1:7890' })
  expect(await routedProxies(orcaProxy)).toEqual([
    { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: '' }
  ])
})

it('fails closed without calling the app-wide route when the settings proxy is down or unsupported', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(Date.parse('2026-12-08T00:00:00Z'))
    writeSettings(join(configDir, 'settings.json'), { HTTPS_PROXY: 'http://127.0.0.1:7891' })
    const directFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
    const proxiedFetch = vi.fn(async () => {
      throw new TypeError('net::ERR_PROXY_CONNECTION_FAILED')
    })
    setMainHttpClient({
      fetch: directFetch,
      fetchThroughProxy: proxiedFetch,
      proxySession: () => null
    })
    const first = await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    const second = await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(first.status).toBe('error')
    expect(second.status).toBe('error')
    // Backoff suppresses repeated dead-proxy attempts while still failing closed.
    expect(proxiedFetch).toHaveBeenCalledTimes(1)
    expect(directFetch).not.toHaveBeenCalled()

    vi.advanceTimersByTime(61_000)
    const third = await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(third.status).toBe('error')
    expect(proxiedFetch).toHaveBeenCalledTimes(2)
    expect(directFetch).not.toHaveBeenCalled()

    // Headless hosts without fetchThroughProxy must also fail closed instead of bypassing the proxy.
    setMainHttpClient({ fetch: directFetch, proxySession: () => null })
    const headless = await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(headless.status).toBe('error')
    expect(directFetch).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps WSL accounts on the app-wide path', async () => {
  expect(await routedProxies({}, { runtime: 'wsl' })).toEqual([])
})

it('skips expired active credentials and holds a 401 only for that credential generation', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const authPreparation = { configDir, envPatch: {}, provenance: 'system' as const }
  const read = () => fetchActiveClaudeRateLimits({ authPreparation })
  let requests = 0
  setMainHttpClient({
    fetch: async () =>
      ++requests === 1
        ? new Response(null, { status: 401 })
        : Response.json({ five_hour: { utilization: 12 } }),
    proxySession: () => null
  })
  credentials.accessTokenExpiresAt = Date.now()
  expect((await read()).usageMetadata).toMatchObject({
    failureKind: 'stale-token',
    attemptedSources: []
  })
  expect(requests).toBe(0)

  credentials.accessTokenExpiresAt += 3_600_000
  expect((await read()).usageMetadata?.failureKind).toBe('stale-token')
  expect((await read()).usageMetadata?.failureKind).toBe('stale-token')
  expect(requests).toBe(1)

  credentials.accessTokenExpiresAt += 3_600_000
  expect((await read()).session?.usedPercent).toBe(12)
  expect(requests).toBe(2)
})

it('polls once as Orca per account and keeps live usage when access is denied', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const request = {
    method: 'GET',
    url: 'https://api.anthropic.com/api/oauth/usage',
    headers: {
      authorization: 'Bearer token',
      'anthropic-beta': 'oauth-2025-04-20',
      'user-agent': 'Orca'
    }
  }
  const requests: unknown[] = []
  const service = new RateLimitService()
  let denied = false
  setMainHttpClient({
    fetch: async (url, init) => {
      requests.push({
        method: init?.method,
        url,
        headers: Object.fromEntries(new Headers(init?.headers))
      })
      if (!denied) {
        return Response.json({ five_hour: { utilization: 12 } })
      }
      service.ingestLiveClaudeRateLimits({
        sevenDay: null,
        configDir,
        fiveHour: { used_percentage: 25, resets_at: Math.floor(Date.now() / 1000) + 3600 }
      })
      return Response.json({ error: { message: 'requires user:profile scope' } }, { status: 403 })
    },
    proxySession: () => null
  })
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir },
    provenance: 'profile:active'
  }))
  try {
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    expect((await service.getState()).claude?.session?.usedPercent).toBe(12)
    expect(requests).toEqual([request])
    expect((await fetchInactiveClaudeAccountUsage({ id: 'idle' })).session?.usedPercent).toBe(12)
    expect(requests).toEqual([request, request])
    denied = true
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    expect(requests).toEqual([request, request, request])
    expect((await service.getState()).claude).toMatchObject({
      status: 'ok',
      session: { usedPercent: 25 },
      usageMetadata: { source: 'live-session' }
    })
  } finally {
    service.stop()
  }
})

it('skips dispatch when credentials expire while the configured proxy waits for system CAs', async () => {
  const trust = await import('../../../network/node-system-ca')
  const transport = await import('../../../network/node-env-proxy-request')
  const send = vi.spyOn(transport, 'sendProxiedHttpRequest').mockResolvedValue(Response.json({}))
  const now = vi.spyOn(Date, 'now').mockReturnValue(100)
  credentials.accessTokenExpiresAt = 101
  const ready = vi.spyOn(trust, 'getOsTrustCa').mockImplementationOnce(async () => {
    await Promise.resolve()
    now.mockReturnValue(102)
    return undefined
  })
  try {
    const result = await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'managed' }
    })
    expect(result.usageMetadata).toMatchObject({ failureKind: 'stale-token', attemptedSources: [] })
    expect(send).not.toHaveBeenCalled()
  } finally {
    ready.mockRestore()
    now.mockRestore()
    send.mockRestore()
  }
})

it('holds 257 distinct rejected logins across passes and retires only the rotated login', async () => {
  let requests = 0
  setMainHttpClient({
    fetch: async () => {
      requests++
      return new Response(null, { status: 401 })
    },
    proxySession: () => null
  })
  const read = async (id: number, token = `rejected-${id}`) => {
    credentials.token = token
    await fetchActiveClaudeRateLimits({
      authPreparation: {
        configDir: join(configDir, String(id)),
        envPatch: {},
        provenance: 'managed',
        runtime: 'wsl'
      }
    })
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let id = 0; id < 257; id++) {
      await read(id)
    }
    expect(requests).toBe(257)
  }
  await read(0, 'replacement')
  await read(1)
  expect(requests).toBe(258)
  await read(0)
  expect(requests).toBe(259)
  await read(257, 'rejected-0')
  expect(requests).toBe(259)
})
