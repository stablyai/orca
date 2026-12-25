import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import type { ClaudeRateLimitFetchOptions } from './claude-usage-fetch-options'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { clearClaudeUsageAdmissionForTests } from './claude-usage-admission'

vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({ token: 'token', source: 'credentials-file' }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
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
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '')
  configDir = mkdtempSync(join(tmpdir(), 'orca-claude-usage-proxy-'))
  managed.file = join(configDir, 'managed-settings.json')
  writeSettings(join(configDir, 'settings.json'), {
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost,.internal'
  })
})

afterEach(() => {
  clearClaudeUsageAdmissionForTests()
  setPlatform(realPlatform)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  setMainHttpClient(null)
  rmSync(configDir, { recursive: true, force: true })
})

async function routedProxies(
  options: Omit<ClaudeRateLimitFetchOptions, 'authPreparation'> = {},
  {
    runtime,
    proxyDown,
    appliesConfiguredProxy
  }: { runtime?: 'wsl'; proxyDown?: boolean; appliesConfiguredProxy?: boolean } = {}
): Promise<unknown[]> {
  clearClaudeUsageAdmissionForTests()
  const routed: unknown[] = []
  const response = (): Response => Response.json({ five_hour: { utilization: 12 } })
  setMainHttpClient({
    fetch: async () => response(),
    appliesConfiguredProxy,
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
    includeResetGrants: false,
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
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    const second = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(first.status).toBe('error')
    expect(second.status).toBe('error')
    // Backoff suppresses repeated dead-proxy attempts while still failing closed.
    expect(proxiedFetch).toHaveBeenCalledTimes(1)
    expect(directFetch).not.toHaveBeenCalled()

    vi.advanceTimersByTime(61_000)
    const third = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(third.status).toBe('error')
    expect(proxiedFetch).toHaveBeenCalledTimes(2)
    expect(directFetch).not.toHaveBeenCalled()

    // Headless hosts without fetchThroughProxy must also fail closed instead of bypassing the proxy.
    setMainHttpClient({ fetch: directFetch, proxySession: () => null })
    const headless = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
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

it('gives slow proxied usage GETs the regular API timeout', async () => {
  vi.useFakeTimers()
  try {
    writeSettings(join(configDir, 'settings.json'), { HTTPS_PROXY: 'http://127.0.0.1:7892' })
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), ms)
      return controller.signal
    })
    const { promise: requestEntered, resolve: enterRequest } = Promise.withResolvers<void>()
    const proxied = Promise.withResolvers<Response>()
    setMainHttpClient({
      fetch: async () => Response.json({ five_hour: { utilization: 12 } }),
      fetchThroughProxy: (_proxy, _url, init) => {
        init?.signal?.addEventListener('abort', () => proxied.reject(init.signal?.reason))
        enterRequest()
        return proxied.promise
      },
      proxySession: () => null
    })
    const usage = fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    await requestEntered
    await vi.advanceTimersByTimeAsync(5_000)
    proxied.resolve(Response.json({ five_hour: { utilization: 12 } }))
    expect((await usage).status).toBe('ok')
  } finally {
    vi.useRealTimers()
  }
})

it('stops polling system-default stored credentials when CLAUDE_CODE_OAUTH_TOKEN is set', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const httpFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  setMainHttpClient({ fetch: httpFetch, proxySession: () => null })

  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'sk-ant-oat-inference-only')
  const procToken = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(procToken.status).toBe('error')
  expect(procToken.usageMetadata?.failureKind).toBe('missing-scope')
  expect(httpFetch).not.toHaveBeenCalled()

  // Managed profiles and WSL drop/ignore host env tokens and continue polling.
  const managedResult = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    authPreparation: { configDir, envPatch: {}, provenance: 'profile:managed' }
  })
  const wslResult = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime: 'wsl' }
  })
  expect(managedResult.status).toBe('ok')
  expect(wslResult.status).toBe('ok')
  expect(httpFetch).toHaveBeenCalledTimes(2)

  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '')
  httpFetch.mockClear()
  writeSettings(join(configDir, 'settings.json'), {
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-settings'
  })
  const settingsToken = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(settingsToken.status).toBe('error')
  expect(settingsToken.usageMetadata?.failureKind).toBe('missing-scope')
  expect(httpFetch).not.toHaveBeenCalled()
})

it('classifies HTTP 403 insufficient_scope responses as missing-scope', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  setMainHttpClient({
    fetch: async () =>
      Response.json(
        { error: { message: 'insufficient_scope for usage endpoint' } },
        { status: 403 }
      ),
    proxySession: () => null
  })
  const usage = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(usage.status).toBe('error')
  expect(usage.usageMetadata?.failureKind).toBe('missing-scope')
  // Cached hold replay must keep missing-scope instead of degrading to stale-token.
  const replayed = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(replayed.status).toBe('error')
  expect(replayed.usageMetadata?.failureKind).toBe('missing-scope')
})

it('routes usage through agentDefaultEnv.claude over global and inherited proxies, lets settings.json win, and keeps other schemes independent', async () => {
  setPlatform('linux')
  vi.stubEnv('https_proxy', 'http://127.0.0.1:9999')
  writeSettings(join(configDir, 'settings.json'), {})
  const withClaudeEnv = (claude: Record<string, string>) => ({
    networkProxySettings: { ...orcaProxy.networkProxySettings, agentDefaultEnv: { claude } }
  })

  expect(
    await routedProxies(
      withClaudeEnv({ HTTPS_PROXY: 'http://127.0.0.1:8787', NO_PROXY: 'localhost,.local' })
    )
  ).toEqual([{ httpProxyUrl: 'http://127.0.0.1:8787', httpProxyBypassRules: 'localhost;.local' }])

  // Scheme-less proxy values default to http://, matching getProxyUrlFromEnvironment.
  expect(await routedProxies(withClaudeEnv({ HTTPS_PROXY: 'proxy.example:3128' }))).toEqual([
    { httpProxyUrl: 'http://proxy.example:3128', httpProxyBypassRules: '' }
  ])

  // HTTP_PROXY-only leaves global HTTPS_PROXY intact for https://api.anthropic.com (#77164).
  expect(await routedProxies(withClaudeEnv({ HTTP_PROXY: 'http://127.0.0.1:8787' }))).toEqual([])
  // Headless client.fetch ignores app proxy, while Claude's launch env still retains global HTTPS_PROXY.
  vi.stubEnv('https_proxy', '')
  expect(
    await routedProxies(withClaudeEnv({ HTTP_PROXY: 'http://127.0.0.1:8787' }), {
      appliesConfiguredProxy: false
    })
  ).toEqual([{ httpProxyUrl: 'http://127.0.0.1:8080', httpProxyBypassRules: '' }])
  vi.stubEnv('https_proxy', 'http://127.0.0.1:9999')

  // settings.json still wins over agentDefaultEnv.claude, matching Claude Code.
  writeSettings(join(configDir, 'settings.json'), { https_proxy: 'http://127.0.0.1:7890' })
  expect(await routedProxies(withClaudeEnv({ HTTPS_PROXY: 'http://127.0.0.1:8787' }))).toEqual([
    { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: '' }
  ])

  // Fails closed without fetchThroughProxy instead of leaking tokens onto the app-wide route.
  writeSettings(join(configDir, 'settings.json'), {})
  clearClaudeUsageAdmissionForTests()
  const directFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  setMainHttpClient({ fetch: directFetch, proxySession: () => null })
  const blocked = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    ...withClaudeEnv({ HTTPS_PROXY: 'http://127.0.0.1:8787' }),
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(blocked.status).toBe('error')
  expect(directFetch).not.toHaveBeenCalled()
})

it('keeps headless usage on the environment route when only settings.json has an unrelated NO_PROXY', async () => {
  writeSettings(join(configDir, 'settings.json'), { NO_PROXY: 'corp.example' })
  expect(
    await routedProxies(
      { networkProxySettings: { httpProxyUrl: 'socks5://127.0.0.1:1' } },
      { appliesConfiguredProxy: false }
    )
  ).toEqual([])
})
