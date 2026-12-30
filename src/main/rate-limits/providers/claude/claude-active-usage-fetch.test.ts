import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usageLoginRefusedAt } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import type * as ClaudeVersions from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { RateLimitService } from '../../service/rate-limit-service'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { clearClaudeUsageAdmissionForTests } from './claude-usage-admission'

vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({ token: 'token', source: 'credentials-file' }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))

vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', async (importOriginal) => ({
  ...(await importOriginal<typeof ClaudeVersions>()),
  probeRecentClaudeCliVersion: async () => '2.1.337'
}))

const managed = vi.hoisted(() => ({ file: '' }))
const shell = vi.hoisted(() => ({
  read: async (): Promise<Record<string, string>> => ({})
}))
vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => managed.file
}))
vi.mock('../../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: () => shell.read()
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
  shell.read = async () => ({})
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

it('stops polling system-default stored credentials when CLAUDE_CODE_OAUTH_TOKEN is set', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const httpFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  setMainHttpClient({ fetch: httpFetch, proxySession: () => null })

  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'sk-ant-oat-inference-only')
  const procToken = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(procToken.status).toBe('error')
  expect(procToken.usageMetadata?.failureKind).toBe('missing-scope')
  expect(httpFetch).not.toHaveBeenCalled()

  // Managed profiles and WSL drop/ignore host env tokens and continue polling.
  const managedResult = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'profile:managed' }
  })
  const wslResult = await fetchActiveClaudeRateLimits({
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
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(settingsToken.status).toBe('error')
  expect(settingsToken.usageMetadata?.failureKind).toBe('missing-scope')
  expect(httpFetch).not.toHaveBeenCalled()
})

it('classifies HTTP 403 insufficient_scope responses as missing-scope', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  let requests = 0
  setMainHttpClient({
    fetch: async () =>
      requests++ === 0
        ? Response.json(
            { error: { message: 'insufficient_scope for usage endpoint' } },
            { status: 403 }
          )
        : Response.json({ five_hour: { utilization: 12 } }),
    proxySession: () => null
  })
  const usage = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(usage.status).toBe('error')
  expect(usage.usageMetadata?.failureKind).toBe('missing-scope')
  // Cached hold replay must keep missing-scope instead of degrading to stale-token.
  const replayed = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(replayed.status).toBe('error')
  expect(replayed.usageMetadata?.failureKind).toBe('missing-scope')
})

it('returns aborted instead of missing-scope when cancelled during OAuth token env detection', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const httpFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  setMainHttpClient({ fetch: httpFetch, proxySession: () => null })
  const controller = new AbortController()
  shell.read = async () => {
    controller.abort()
    return { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-shell' }
  }

  const result = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'system' },
    signal: controller.signal
  })
  expect(result.status).toBe('error')
  expect(result.error).toBe('Rate-limit fetch aborted')
  expect(result.usageMetadata?.failureKind).toBeUndefined()
  expect(httpFetch).not.toHaveBeenCalled()
})

it('checks CLAUDE_CODE_OAUTH_TOKEN against launchEnv instead of unfiltered shell env', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const httpFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 12 } }))
  setMainHttpClient({ fetch: httpFetch, proxySession: () => null })
  shell.read = async () => ({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-shell-only' })

  const unfiltered = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'system' }
  })
  expect(unfiltered.status).toBe('error')
  expect(unfiltered.usageMetadata?.failureKind).toBe('missing-scope')
  expect(httpFetch).not.toHaveBeenCalled()

  // Matches nativeChatInheritShellEnvironment=false where the child env omits the shell-only token.
  const filtered = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'system' },
    launchEnv: {}
  })
  expect(filtered.status).toBe('ok')
  expect(httpFetch).toHaveBeenCalledTimes(1)

  httpFetch.mockClear()
  const childToken = await fetchActiveClaudeRateLimits({
    authPreparation: { configDir, envPatch: {}, provenance: 'system' },
    launchEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-child' }
  })
  expect(childToken.status).toBe('error')
  expect(childToken.usageMetadata?.failureKind).toBe('missing-scope')
  expect(httpFetch).not.toHaveBeenCalled()
})

const refusedPlan = () =>
  Response.json(
    {
      type: 'error',
      error: {
        type: 'permission_error',
        message: 'OAuth authentication is currently not allowed for this organization.',
        details: {
          error_visibility: 'user_facing',
          error_code: 'oauth_not_allowed_for_organization'
        }
      }
    },
    { status: 403 }
  )

it('reads a refused subscription as one, and asks again once the person refreshes', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })
  let paid = false
  let sent = 0
  setMainHttpClient({
    fetch: async () => {
      sent += 1
      return paid
        ? Response.json({ seven_day: { utilization: 4, resets_at: '2099-01-01T00:00:00Z' } })
        : refusedPlan()
    },
    proxySession: () => null
  })
  const authPreparation = {
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir },
    provenance: 'profile:a'
  }
  const read = async (explicit: boolean) => {
    vi.setSystemTime(Date.now() + 11_000)
    const limits = await fetchActiveClaudeRateLimits({ authPreparation, explicit })
    return [limits.usageMetadata?.failureKind ?? limits.weekly?.usedPercent, sent]
  }
  try {
    expect(await read(false)).toEqual(['no-subscription', 1])
    paid = true
    expect(await read(false)).toEqual(['no-subscription', 1])
    expect(await read(true)).toEqual([4, 2])
    expect(await read(false)).toEqual([4, 3])
  } finally {
    vi.useRealTimers()
  }
})

// Dating a repeated refusal by its repeat makes automatic switching skip a renewed account for longer than a day.
it('counts a refused subscription for a day from the refusal, not from its last repeat', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const refusedAt = 1_800_000_000_000
  const hour = 60 * 60 * 1000
  vi.useFakeTimers({ now: refusedAt, toFake: ['Date'] })
  const fetch = vi.fn(async () => refusedPlan())
  setMainHttpClient({ fetch, proxySession: () => null })
  const read = () =>
    fetchActiveClaudeRateLimits({
      authPreparation: { configDir, envPatch: {}, provenance: 'profile:a' }
    })
  try {
    await read()
    vi.setSystemTime(refusedAt + 23 * hour)
    const repeated = await read()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(usageLoginRefusedAt(repeated, refusedAt + 23 * hour)).toBe(refusedAt)
    expect(usageLoginRefusedAt(repeated, refusedAt + 24 * hour)).toBeUndefined()
    const signedOut = {
      ...repeated,
      usageMetadata: { ...repeated.usageMetadata, signedOutAt: refusedAt - hour }
    }
    expect(usageLoginRefusedAt(signedOut, refusedAt + 24 * hour)).toBe(refusedAt - hour)
  } finally {
    vi.useRealTimers()
  }
})

// Replaying the refusal over newer usage makes automatic switching skip a working account for a day.
it('asks again after a refused subscription only once Claude reports newer usage', async () => {
  writeSettings(join(configDir, 'settings.json'), {})
  const start = 1_800_000_000_000
  vi.useFakeTimers({ now: start, toFake: ['Date'] })
  const answers = [refusedPlan(), refusedPlan()]
  let sent = 0
  setMainHttpClient({
    fetch: async () => {
      sent += 1
      return (
        answers.shift() ??
        Response.json({ seven_day: { utilization: 22, resets_at: '2099-01-01T00:00:00Z' } })
      )
    },
    proxySession: () => null
  })
  const service = new RateLimitService()
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir },
    provenance: 'profile:a'
  }))
  const post = (used_percentage: number, turnEndedAt?: number) =>
    service.ingestLiveClaudeRateLimits({
      configDir,
      sessionId: 'chat',
      turnEndedAt,
      fiveHour: null,
      sevenDay: { used_percentage, resets_at: '2099-01-01T00:00:00Z' }
    })
  const check = async () => {
    vi.setSystemTime(Date.now() + 60_000)
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null })
    const { claude } = await service.getState()
    return [
      claude && usageLoginRefusedAt(claude, Date.now()) !== undefined,
      claude?.weekly?.usedPercent,
      sent
    ]
  }
  try {
    expect(await check()).toEqual([true, undefined, 1])
    post(20)
    post(20)
    post(20, start)
    expect(await check()).toEqual([true, undefined, 1])
    post(21)
    expect(await check()).toEqual([true, undefined, 2])
    post(21, Date.now() + 1)
    expect(await check()).toEqual([false, 22, 3])
  } finally {
    service.stop()
    vi.useRealTimers()
  }
})

it.each([12, 90, 100])('sends only the plain usage read on a refresh at %i%%', async (percent) => {
  writeSettings(join(configDir, 'settings.json'), {})
  const sent: { url: string; method?: string; userAgent: string | null }[] = []
  setMainHttpClient({
    fetch: async (url, init) => {
      sent.push({
        url,
        method: init?.method,
        userAgent: new Headers(init?.headers).get('user-agent')
      })
      return Response.json({
        five_hour: { utilization: percent, resets_at: '2099-01-01T00:00:00Z' }
      })
    },
    proxySession: () => null
  })
  const service = new RateLimitService()
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir },
    provenance: 'profile:a'
  }))
  try {
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    expect((await service.getState()).claude?.session?.usedPercent).toBe(percent)
    expect(sent).toEqual([
      { url: 'https://api.anthropic.com/api/oauth/usage', method: 'GET', userAgent: null }
    ])
  } finally {
    service.stop()
  }
})
