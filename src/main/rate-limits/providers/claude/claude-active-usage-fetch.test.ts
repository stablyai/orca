import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getMainHttpClient, setMainHttpClient } from '../../../network/http-client'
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
  { runtime, proxyDown }: { runtime?: 'wsl'; proxyDown?: boolean } = {}
): Promise<unknown[]> {
  clearClaudeUsageAdmissionForTests()
  const routed: unknown[] = []
  const bypassStyles: unknown[] = []
  const response = (): Response => Response.json({ five_hour: { utilization: 12 } })
  setMainHttpClient({
    fetch: async () => response(),
    fetchThroughProxy: async (proxy, _url, _init, proxyOpts) => {
      routed.push(proxy)
      bypassStyles.push(proxyOpts?.bypassRuleStyle)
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
  expect(bypassStyles.every((style) => style === 'no-proxy')).toBe(true)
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
  // Scheme-less host:port entries resolve as HTTP proxies, matching environment proxy parsing.
  writeSettings(join(configDir, 'settings.json'), { HTTPS_PROXY: '127.0.0.1:7890' })
  expect(await routedProxies()).toEqual([
    { httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: '' }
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

    // Malformed or unsupported-protocol proxy URLs in settings.json must also fail closed.
    writeSettings(join(configDir, 'settings.json'), { HTTPS_PROXY: 'ftp://127.0.0.1:7890' })
    setMainHttpClient({
      fetch: directFetch,
      fetchThroughProxy: proxiedFetch,
      proxySession: () => null
    })
    const invalid = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(invalid.status).toBe('error')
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

it('routes usage through agentDefaultEnv.claude over Orca proxy, lets settings.json win, scrubs inherited lowercase proxy, and fails closed without proxy transport', async () => {
  setPlatform('linux')
  vi.stubEnv('https_proxy', 'http://127.0.0.1:9999')
  writeSettings(join(configDir, 'settings.json'), {})
  expect(
    await routedProxies({
      ...orcaProxy,
      claudeAgentEnv: { HTTPS_PROXY: 'http://127.0.0.1:8787', NO_PROXY: 'localhost,.local' }
    })
  ).toEqual([{ httpProxyUrl: 'http://127.0.0.1:8787', httpProxyBypassRules: 'localhost;.local' }])

  writeSettings(join(configDir, 'settings.json'), {
    https_proxy: 'http://127.0.0.1:7890'
  })
  expect(
    await routedProxies({
      ...orcaProxy,
      claudeAgentEnv: { HTTPS_PROXY: 'http://127.0.0.1:8787' }
    })
  ).toEqual([{ httpProxyUrl: 'http://127.0.0.1:7890', httpProxyBypassRules: '' }])

  writeSettings(join(configDir, 'settings.json'), {})
  clearClaudeUsageAdmissionForTests()
  const directFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  setMainHttpClient({ fetch: directFetch, proxySession: () => null })
  const blocked = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    claudeAgentEnv: { HTTPS_PROXY: 'http://127.0.0.1:8787' },
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(blocked.status).toBe('error')
  expect(directFetch).not.toHaveBeenCalled()
})

it('keeps global HTTPS_PROXY on HTTP_PROXY-only override, enforces explicit direct opt-out, and fails closed on headless equal-value SOCKS proxy', async () => {
  setPlatform('linux')
  writeSettings(join(configDir, 'settings.json'), {})
  // HTTP_PROXY-only leaves Orca's HTTPS_PROXY intact for https://api.anthropic.com.
  expect(
    await routedProxies({
      ...orcaProxy,
      claudeAgentEnv: { HTTP_PROXY: 'http://127.0.0.1:8787' }
    })
  ).toEqual([])

  // Explicitly blanking HTTPS_PROXY over an active Orca proxy routes via fetchDirect, never app-wide fetch.
  clearClaudeUsageAdmissionForTests()
  const appWideFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  const directFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  const proxiedFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  setMainHttpClient({
    appliesConfiguredProxy: true,
    fetch: appWideFetch,
    fetchThroughProxy: proxiedFetch,
    fetchDirect: directFetch,
    proxySession: () => null
  })
  const optedOut = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    ...orcaProxy,
    claudeAgentEnv: { HTTPS_PROXY: '' },
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(optedOut.status).toBe('ok')
  expect(directFetch).toHaveBeenCalledTimes(1)
  expect(appWideFetch).not.toHaveBeenCalled()
  expect(proxiedFetch).not.toHaveBeenCalled()

  // Without fetchDirect support, an explicit direct opt-out fails closed instead of hitting the active proxy.
  clearClaudeUsageAdmissionForTests()
  setMainHttpClient({
    appliesConfiguredProxy: true,
    fetch: appWideFetch,
    fetchThroughProxy: proxiedFetch,
    proxySession: () => null
  })
  const blockedDirect = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    ...orcaProxy,
    claudeAgentEnv: { HTTPS_PROXY: '' },
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(blockedDirect.status).toBe('error')
  expect(appWideFetch).not.toHaveBeenCalled()

  // Headless Node fetch ignores socks5:// and goes direct; equal-value socks5:// must still fail closed.
  clearClaudeUsageAdmissionForTests()
  vi.stubEnv('HTTPS_PROXY', 'socks5://127.0.0.1:1080')
  setMainHttpClient(null)
  const defaultClient = getMainHttpClient()
  const defaultFetchSpy = vi.fn(defaultClient.fetch)
  const defaultProxySpy = vi.fn(defaultClient.fetchThroughProxy!)
  setMainHttpClient({
    ...defaultClient,
    fetch: defaultFetchSpy,
    fetchThroughProxy: defaultProxySpy
  })
  const blockedSocks = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    claudeAgentEnv: { HTTPS_PROXY: 'socks5://127.0.0.1:1080' },
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(blockedSocks.status).toBe('error')
  expect(defaultProxySpy).toHaveBeenCalledTimes(1)
  expect(defaultFetchSpy).not.toHaveBeenCalled()

  // Under an unusable headless HTTPS_PROXY=socks5://, explicitly blanking HTTPS_PROXY routes via fetchDirect instead of failing on client.fetch.
  clearClaudeUsageAdmissionForTests()
  const socksDirectFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  const socksAppFetch = vi.fn(async () => {
    throw new Error('Unsupported proxy protocol for headless fetch: socks5:')
  })
  setMainHttpClient({
    appliesConfiguredProxy: false,
    fetch: socksAppFetch,
    fetchThroughProxy: proxiedFetch,
    fetchDirect: socksDirectFetch,
    proxySession: () => null
  })
  const directOverSocks = await fetchActiveClaudeRateLimits({
    includeResetGrants: false,
    claudeAgentEnv: { HTTPS_PROXY: '' },
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(directOverSocks.status).toBe('ok')
  expect(socksDirectFetch).toHaveBeenCalledTimes(1)
  expect(socksAppFetch).not.toHaveBeenCalled()

  // An unparseable inherited proxy (socks5h:// or out-of-range port) with NO_PROXY in Claude env is NOT a direct opt-out; keep app-wide so headless fails closed.
  for (const invalidProxy of ['socks5h://127.0.0.1:1080', 'http://proxy.corp:99999']) {
    clearClaudeUsageAdmissionForTests()
    vi.stubEnv('HTTPS_PROXY', invalidProxy)
    setMainHttpClient(null)
    const headlessClient = getMainHttpClient()
    const directSpy = vi.fn(headlessClient.fetchDirect!)
    const appFetchSpy = vi.fn(headlessClient.fetch)
    setMainHttpClient({
      ...headlessClient,
      fetch: appFetchSpy,
      fetchDirect: directSpy
    })
    const blockedInvalid = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      claudeAgentEnv: { NO_PROXY: 'localhost' },
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(blockedInvalid.status).toBe('error')
    expect(directSpy).not.toHaveBeenCalled()
    expect(appFetchSpy).toHaveBeenCalledTimes(1)
  }

  // Desktop settings-source bare bypass rule ('anthropic.com') does not cover subdomains in Chromium, so NO_PROXY='anthropic.com' still routes via fetchThroughProxy with no-proxy style.
  writeSettings(join(configDir, 'settings.json'), {})
  expect(
    await routedProxies({
      networkProxySettings: {
        httpProxyUrl: 'http://127.0.0.1:8080',
        httpProxyBypassRules: 'anthropic.com'
      },
      claudeAgentEnv: { NO_PROXY: 'anthropic.com' }
    })
  ).toEqual([{ httpProxyUrl: 'http://127.0.0.1:8080', httpProxyBypassRules: 'anthropic.com' }])
})
