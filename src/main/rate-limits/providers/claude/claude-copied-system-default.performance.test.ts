// Incident (STA-25434, introduced by #61188): System Default Claude OAuth usage reads ran
// synchronous disk checks (existsSync, statSync, readFileSync) on every poll and re-enumerated
// profile homes + re-scanned checked homes on every 15-minute poll.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsModule from 'node:fs'
import type * as FsPromisesModule from 'node:fs/promises'
import type * as KeychainModule from '../../../claude-accounts/runtime-auth/keychain'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fsSyncSpies = vi.hoisted(() => ({
  accessSync: vi.fn(),
  existsSync: vi.fn(),
  lstatSync: vi.fn(),
  readdirSync: vi.fn(),
  readFileSync: vi.fn(),
  realpathSync: vi.fn(),
  statSync: vi.fn()
}))

const fsAsyncSpies = vi.hoisted(() => ({
  access: vi.fn(),
  readdir: vi.fn(),
  readFile: vi.fn()
}))

vi.mock('./claude-oauth-profile-plan', () => ({
  fetchClaudeProfilePlanType: async () => undefined
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>()
  fsSyncSpies.accessSync.mockImplementation((...args: Parameters<typeof actual.accessSync>) =>
    actual.accessSync(...args)
  )
  fsSyncSpies.existsSync.mockImplementation((...args: Parameters<typeof actual.existsSync>) =>
    actual.existsSync(...args)
  )
  fsSyncSpies.lstatSync.mockImplementation((...args: Parameters<typeof actual.lstatSync>) =>
    actual.lstatSync(...args)
  )
  fsSyncSpies.readdirSync.mockImplementation((...args: Parameters<typeof actual.readdirSync>) =>
    actual.readdirSync(...args)
  )
  fsSyncSpies.readFileSync.mockImplementation((...args: Parameters<typeof actual.readFileSync>) =>
    actual.readFileSync(...args)
  )
  fsSyncSpies.realpathSync.mockImplementation((...args: Parameters<typeof actual.realpathSync>) =>
    actual.realpathSync(...args)
  )
  fsSyncSpies.statSync.mockImplementation((...args: Parameters<typeof actual.statSync>) =>
    actual.statSync(...args)
  )
  return {
    ...actual,
    accessSync: fsSyncSpies.accessSync,
    existsSync: fsSyncSpies.existsSync,
    lstatSync: fsSyncSpies.lstatSync,
    readdirSync: fsSyncSpies.readdirSync,
    readFileSync: fsSyncSpies.readFileSync,
    realpathSync: fsSyncSpies.realpathSync,
    statSync: fsSyncSpies.statSync
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  fsAsyncSpies.access.mockImplementation((...args: Parameters<typeof actual.access>) =>
    actual.access(...args)
  )
  fsAsyncSpies.readdir.mockImplementation((...args: Parameters<typeof actual.readdir>) =>
    actual.readdir(...args)
  )
  fsAsyncSpies.readFile.mockImplementation((...args: Parameters<typeof actual.readFile>) =>
    actual.readFile(...args)
  )
  return {
    ...actual,
    access: fsAsyncSpies.access,
    readdir: fsAsyncSpies.readdir,
    readFile: fsAsyncSpies.readFile
  }
})

vi.mock('../../../claude-accounts/runtime-auth/keychain', async (importOriginal) => {
  const actual = await importOriginal<typeof KeychainModule>()
  return {
    ...actual,
    readActiveClaudeKeychainCredentialsStrict: async () => null
  }
})

import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'

function resetSpies(): void {
  for (const spy of Object.values(fsSyncSpies)) {
    spy.mockClear()
  }
  for (const spy of Object.values(fsAsyncSpies)) {
    spy.mockClear()
  }
}

function totalSyncFsCalls(): number {
  return Object.values(fsSyncSpies).reduce((sum, spy) => sum + spy.mock.calls.length, 0)
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, JSON.stringify(value))
}

function writeClaudeCredentials(dir: string, accessToken: string, refreshToken: string): void {
  mkdirSync(dir, { recursive: true })
  writeJson(join(dir, '.credentials.json'), {
    claudeAiOauth: { accessToken, refreshToken }
  })
}

function writeClaudeLogin(file: string, emailAddress: string, organizationUuid: string): void {
  writeJson(file, {
    oauthAccount: { emailAddress, organizationUuid }
  })
}

describe('System Default Claude usage copied-login check perf contract (STA-25434)', () => {
  let root: string
  let dataRoot: string
  let userHome: string
  let systemConfigDir: string
  let httpFetch: ReturnType<typeof vi.fn<() => Promise<Response>>>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-09T12:00:00Z'))
    for (const key of PROXY_ENVIRONMENT_KEYS) {
      vi.stubEnv(key, '')
    }
    root = mkdtempSync(join(tmpdir(), 'orca-claude-copied-perf-'))
    dataRoot = join(root, 'data')
    userHome = join(root, 'home')
    systemConfigDir = join(userHome, '.claude')
    mkdirSync(dataRoot, { recursive: true })
    mkdirSync(systemConfigDir, { recursive: true })
    writeClaudeCredentials(systemConfigDir, 'sys-access-token', 'sys-refresh-token')
    writeClaudeLogin(join(userHome, '.claude.json'), 'alice@example.com', 'org-alice')

    const router = new ClaudeProfileRouter({
      dataRoot,
      userHome,
      env: {},
      getSettings: () => ({
        claudeManagedAccounts: [],
        activeClaudeManagedAccountId: null,
        activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} },
        agentStatusHooksEnabled: false,
        disabledTuiAgents: []
      })
    })
    installClaudeProfileRouter(router)

    httpFetch = vi.fn(async () => Response.json({ five_hour: { utilization: 18 } }))
    setMainHttpClient({
      fetch: httpFetch,
      proxySession: () => null
    })
  })

  afterEach(() => {
    installClaudeProfileRouter(undefined)
    setMainHttpClient(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  })

  async function pollSystemDefault() {
    return fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: {
        configDir: systemConfigDir,
        envPatch: {},
        provenance: 'system',
        runtime: 'host',
        wslDistro: null,
        wslLinuxConfigDir: null,
        readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
      }
    })
  }

  it('performs 0 sync fs calls on clean profiles and caches marker absence across 15-minute polls', async () => {
    resetSpies()
    const first = await pollSystemDefault()
    expect(first.status).toBe('ok')
    expect(totalSyncFsCalls()).toBe(0)

    const markerPath = join(dataRoot, 'claude-runtime-auth', 'system-default-auth.json')
    expect(
      fsAsyncSpies.access.mock.calls.filter(([target]) => String(target) === markerPath).length
    ).toBe(1)

    resetSpies()
    vi.advanceTimersByTime(15 * 60_000)
    const second = await pollSystemDefault()
    expect(second.status).toBe('ok')
    expect(totalSyncFsCalls()).toBe(0)
    expect(
      fsAsyncSpies.access.mock.calls.filter(([target]) => String(target) === markerPath).length
    ).toBe(0)
    expect(fsAsyncSpies.readdir).not.toHaveBeenCalled()
  })

  it('performs 0 sync fs calls on marked profiles and avoids rescanning unchanged homes on 15-minute polls', async () => {
    mkdirSync(join(dataRoot, 'claude-runtime-auth'), { recursive: true })
    writeJson(join(dataRoot, 'claude-runtime-auth', 'system-default-auth.json'), { legacy: true })

    const profilesRoot = join(dataRoot, 'claude-profiles')
    const homeA = join(profilesRoot, 'acct-a', 'home')
    const homeB = join(profilesRoot, 'acct-b', 'home')
    writeClaudeCredentials(homeA, 'acct-a-access', 'acct-a-refresh')
    writeClaudeLogin(join(homeA, '.claude.json'), 'bob@example.com', 'org-bob')
    writeClaudeCredentials(homeB, 'acct-b-access', 'acct-b-refresh')
    writeClaudeLogin(join(homeB, '.claude.json'), 'carol@example.com', 'org-carol')

    resetSpies()
    const first = await pollSystemDefault()
    expect(first.status).toBe('ok')
    expect(totalSyncFsCalls()).toBe(0)
    expect(fsAsyncSpies.readdir).toHaveBeenCalledTimes(1)

    // Advance by the default 15-minute poll interval twice without changing profiles or tokens.
    resetSpies()
    vi.advanceTimersByTime(15 * 60_000)
    const second = await pollSystemDefault()
    expect(second.status).toBe('ok')
    expect(totalSyncFsCalls()).toBe(0)
    expect(fsAsyncSpies.readdir).not.toHaveBeenCalled()
    expect(
      fsAsyncSpies.readFile.mock.calls.filter(([target]) => String(target).startsWith(profilesRoot))
        .length
    ).toBe(0)

    resetSpies()
    vi.advanceTimersByTime(15 * 60_000)
    const third = await pollSystemDefault()
    expect(third.status).toBe('ok')
    expect(totalSyncFsCalls()).toBe(0)
    expect(fsAsyncSpies.readdir).not.toHaveBeenCalled()
    expect(
      fsAsyncSpies.readFile.mock.calls.filter(([target]) => String(target).startsWith(profilesRoot))
        .length
    ).toBe(0)
  })

  it('still detects copied system default credentials with 0 sync fs calls and recovers after re-sign-in', async () => {
    mkdirSync(join(dataRoot, 'claude-runtime-auth'), { recursive: true })
    writeJson(join(dataRoot, 'claude-runtime-auth', 'system-default-auth.json'), { legacy: true })

    const homeB = join(dataRoot, 'claude-profiles', 'acct-b', 'home')
    writeClaudeCredentials(homeB, 'sys-access-token', 'other-refresh')
    writeClaudeLogin(join(homeB, '.claude.json'), 'bob@example.com', 'org-bob')

    resetSpies()
    const mismatch = await pollSystemDefault()
    expect(mismatch.status).toBe('error')
    expect(mismatch.error).toBe(
      'System default credentials match bob@example.com. Sign in to System default again.'
    )
    expect(mismatch.usageMetadata?.failureKind).toBe('missing-credentials')
    expect(httpFetch).not.toHaveBeenCalled()
    expect(totalSyncFsCalls()).toBe(0)

    // Re-signing into System Default with a fresh token clears the mismatch immediately.
    writeClaudeCredentials(systemConfigDir, 'fresh-sys-token', 'fresh-sys-refresh')
    resetSpies()
    const recovered = await pollSystemDefault()
    expect(recovered.status).toBe('ok')
    expect(httpFetch).toHaveBeenCalledTimes(1)
    expect(totalSyncFsCalls()).toBe(0)
  })
})
