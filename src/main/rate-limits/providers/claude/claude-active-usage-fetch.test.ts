import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import type { ClaudeRateLimitFetchOptions } from './claude-usage-fetch-options'
import { CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE } from './claude-usage-result'
import type { ClaudeOAuthCredentialReadResult } from './claude-oauth-credentials'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'

const mockState = vi.hoisted(
  (): {
    credentials: ClaudeOAuthCredentialReadResult
    managedFile: string
  } => ({
    credentials: {
      token: 'token',
      hasRefreshableCredentials: false,
      source: 'credentials-file'
    },
    managedFile: ''
  })
)
vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => mockState.credentials,
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))

vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => mockState.managedFile
}))
vi.mock('../../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => ({})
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
  mockState.credentials = {
    token: 'token',
    hasRefreshableCredentials: false,
    source: 'credentials-file'
  }
  configDir = mkdtempSync(join(tmpdir(), 'orca-claude-usage-proxy-'))
  mockState.managedFile = join(configDir, 'managed-settings.json')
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
  writeSettings(mockState.managedFile, { HTTPS_PROXY: 'http://10.0.0.1:3128' })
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

it('reports non-subscription or env OAuth auth instead of sign-in required when a stale Keychain record remains', async () => {
  writeSettings(join(configDir, 'settings.json'), {
    ANTHROPIC_AUTH_TOKEN: 'sk-proxy-token',
    ANTHROPIC_BASE_URL: 'https://gw.example'
  })
  const staleRecords: ClaudeOAuthCredentialReadResult[] = [
    {
      token: null,
      hasRefreshableCredentials: false,
      hasSubscriptionRecord: true,
      source: 'legacy-keychain'
    },
    {
      token: null,
      hasRefreshableCredentials: true,
      source: 'legacy-keychain'
    }
  ]
  for (const credentials of staleRecords) {
    mockState.credentials = credentials
    const reading = await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(reading).toMatchObject({
      status: 'error',
      error: CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE,
      usageMetadata: { failureKind: 'usage-unavailable', apiKeyBilling: true }
    })
  }

  // Transient Keychain read failures stay keychain-unavailable so gateway subscriptions keep prior windows.
  mockState.credentials = {
    token: null,
    hasRefreshableCredentials: false,
    unavailable: true,
    source: 'none'
  }
  expect(
    await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
  ).toMatchObject({
    status: 'error',
    error: 'Claude usage is unavailable.',
    usageMetadata: { failureKind: 'keychain-unavailable' }
  })

  // Managed accounts stay isolated from System default settings.json auth.
  mockState.credentials = {
    token: null,
    hasRefreshableCredentials: false,
    hasSubscriptionRecord: true,
    source: 'scoped-keychain'
  }
  expect(
    await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'managed' }
    })
  ).toMatchObject({
    status: 'error',
    error: 'Sign in again to use this account.',
    usageMetadata: { failureKind: 'missing-credentials' }
  })

  // Stale non-refreshable Keychain token rejected with 401 still defers to settings.json billing.
  mockState.credentials = {
    token: 'stale-token',
    hasRefreshableCredentials: false,
    source: 'legacy-keychain'
  }
  setMainHttpClient({
    fetch: async () => new Response('unauthorized', { status: 401 }),
    proxySession: () => null
  })
  expect(
    await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
  ).toMatchObject({
    status: 'error',
    error: CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE,
    usageMetadata: { failureKind: 'usage-unavailable', apiKeyBilling: true }
  })

  // Settings-level CLAUDE_CODE_OAUTH_TOKEN also avoids a false sign-out.
  writeSettings(join(configDir, 'settings.json'), {
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-test'
  })
  mockState.credentials = {
    token: null,
    hasRefreshableCredentials: false,
    hasSubscriptionRecord: true,
    source: 'legacy-keychain'
  }
  expect(
    await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
  ).toMatchObject({
    status: 'error',
    error: 'Claude usage updates the next time Claude runs.',
    usageMetadata: { failureKind: 'missing-scope' }
  })

  // Without any settings/env override, a cleared Keychain subscription still reports sign-in required.
  writeSettings(join(configDir, 'settings.json'), {})
  expect(
    await fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
  ).toMatchObject({
    status: 'error',
    error: 'Sign in again to use this account.',
    usageMetadata: { failureKind: 'missing-credentials' }
  })
})
