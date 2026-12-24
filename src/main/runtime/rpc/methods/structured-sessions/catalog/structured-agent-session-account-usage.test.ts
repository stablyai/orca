import type * as FsPromises from 'node:fs/promises'
import type * as ClaudeActiveUsageFetch from '../../../../../rate-limits/providers/claude/claude-active-usage-fetch'
import type * as HostProgram from '../../../../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { indexAccountUsageObservations } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../../../antigravity/agy-account-selection'
import { setMainHttpClient } from '../../../../../network/http-client'
import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest
} from '../../../../../rate-limits/providers/claude/claude-oauth-profile-plan'
import { stopClaudeOAuthUsage } from '../../../../../rate-limits/providers/claude/claude-oauth-usage-stop'
import { clearClaudeUsageAdmissionForTests } from '../../../../../rate-limits/providers/claude/claude-usage-admission'
import { readAntigravityAccountUsage } from './antigravity-session-account-usage'
import { readSessionAccountUsage } from './structured-agent-session-account-usage'

const route = vi.hoisted(() => ({
  guest: false,
  cachedAt: 0,
  home: '/old',
  system: false,
  change: false,
  email: 'system@example.test',
  inherited: '',
  realFetch: false,
  whileResolving: () => {},
  whileReadingCredentials: () => {},
  whileSendingUsage: () => {}
}))
const login = vi.hoisted((): { email: string | null } => ({ email: 'old@example.test' }))
const vaultStat = vi.hoisted(() =>
  vi.fn(async (): Promise<void> => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    stat: (...args: Parameters<typeof fs.stat>) =>
      args[0] === '/test/vault' ? vaultStat() : fs.stat(...args)
  }
})

vi.mock('../../../../../antigravity/antigravity-host-acp', () => ({
  agySignsInWithPersonalGoogle: async () => true
}))
const discovery = vi.hoisted(() => ({
  shell: vi.fn(async () => ({ PATH: '/shell-only' })),
  resolve: vi.fn(async (_command: string, { env }: { env: NodeJS.ProcessEnv }) =>
    env.PATH === '/shell-only' ? '/shell-only/agy' : null
  ),
  selection: vi.fn(
    async (): Promise<{ selectedAccountId: string | null; accountIds: string[] }> => ({
      selectedAccountId: 'next',
      accountIds: ['next']
    })
  ),
  list: vi.fn(async () => ({
    selectedAccountId: 'next',
    accounts: [{ id: 'next', email: 'next@example.test' }],
    currentAccount: login
  }))
}))
vi.mock('../../../../../wsl/filesystem/wsl-guest-windows-drive-path', () => ({
  isWslHostOrcadProcessAsync: async () => route.guest
}))
vi.mock(
  '../../../../../rate-limits/providers/antigravity/antigravity-usage-host-program',
  async (importOriginal) => ({
    ...(await importOriginal<typeof HostProgram>()),
    resolveAntigravityHostProgram: discovery.resolve
  })
)
vi.mock('../../../../../antigravity/native-account-host', () => ({
  getAntigravityAccountVaultPath: () => '/test/vault',
  getAntigravityAccountService: async () => ({
    readSelection: discovery.selection,
    listAccounts: discovery.list
  })
}))
vi.mock('../creation/structured-agent-session-gate', () => ({}))
vi.mock('../../../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () =>
    route.guest
      ? undefined
      : {
          userConfigDir: () => (route.cachedAt ? route.home : undefined),
          selectedProfile: () => (route.system ? null : { accountId: 'next' }),
          preparation: () => ({
            configDir: route.home,
            provenance: 'system',
            envPatch: {},
            readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
          }),
          systemDefaultLoginAsync: async () => ({ email: route.email }),
          accountUsagePreparation: () => ({
            configDir: '/next',
            provenance: 'profile:next',
            envPatch: {},
            readingAccount: { accountId: 'next', runtime: 'host', wslDistro: null }
          })
        }
}))
vi.mock('../../../../../rate-limits/providers/claude/claude-copied-system-default', () => ({
  findCopiedSystemDefaultMismatch: async () => null
}))
vi.mock('../../../../../rate-limits/providers/claude/claude-non-subscription-auth', () => ({
  claudeUsesNonSubscriptionAuth: async (_dir: string, env: Record<string, string>) =>
    env?.CLAUDE_CODE_USE_VERTEX === '1'
}))
vi.mock(
  '../../../../../rate-limits/providers/claude/claude-active-usage-fetch',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ClaudeActiveUsageFetch>()
    return {
      fetchActiveClaudeRateLimits: async (
        ...args: Parameters<typeof actual.fetchActiveClaudeRateLimits>
      ) => {
        if (route.realFetch) {
          return actual.fetchActiveClaudeRateLimits(...args)
        }
        route.email = 'changed@example.test'
        return { provider: 'claude', status: 'ok' }
      }
    }
  }
)
vi.mock(
  '../../../../../rate-limits/providers/claude/claude-oauth-credentials',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readClaudeOAuthCredentials: async () => {
      route.whileReadingCredentials()
      return {
        token: 'tok-session-usage',
        hasRefreshableCredentials: true,
        source: 'credentials-file'
      }
    }
  })
)
vi.mock('../../../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => '/next/no-managed-settings.json'
}))
vi.mock('../../../../agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: discovery.shell,
  createStructuredAgentEnvironmentResolvers: () => ({
    resolveBaseEnvironment: async () => {
      route.whileResolving()
      return route.inherited ? { CLAUDE_CONFIG_DIR: route.inherited } : {}
    }
  })
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '0')
})
afterEach(() => {
  route.cachedAt = 0
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  route.guest = false
  route.change = false
  route.email = 'system@example.test'
  route.inherited = ''
  route.realFetch = false
  route.whileResolving = () => {}
  route.whileReadingCredentials = () => {}

  route.system = false
  route.home = '/old'
  login.email = 'old@example.test'
})
function read(
  provider: string,
  cachedId: string | null = 'old',
  cachedEmail: string | null = null,
  options?: { business?: boolean; signal?: AbortSignal }
) {
  const limits = {
    provider,
    status: 'ok',
    session: { utilization: 25 },
    weekly: null,
    usageMetadata: { account: { id: cachedId, email: cachedEmail } }
  }
  const context = {
    record: { provider, accountHome: { path: route.home, variable: 'CODEX_HOME' } },
    host: {
      deps: {
        agents: {
          registration: () => ({
            adapter: {
              readAccountUsage: async () => ({
                live: true,
                account: { email: 'live@example.test' },
                rateLimits: limits
              })
            }
          })
        }
      }
    },
    runtime: {
      requireStore: () => ({
        getSettings: () => ({
          antigravityChatAuth: options?.business
            ? { method: 'oauth-business', gcpProject: 'example', gcpLocation: 'global' }
            : undefined,
          claudeOAuthUsageEnabled: route.change,
          agentDefaultEnv:
            route.system && !route.inherited
              ? { claude: { CLAUDE_CONFIG_DIR: `${route.home}/` } }
              : {},
          claudeManagedAccounts: [{ id: 'next', email: 'next@example.test' }]
        })
      }),
      getUsageRateLimits: () => ({
        getState: async () => ({ antigravity: limits }),
        cachedAccountUsage: () =>
          indexAccountUsageObservations(
            route.cachedAt
              ? {
                  ...limits,
                  updatedAt: route.cachedAt,
                  usageMetadata: {
                    readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
                  }
                }
              : null,
            []
          )
      })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account read dependencies are reached.
  const request = context as unknown as Parameters<typeof readSessionAccountUsage>[0]
  if (options?.signal) {
    return readAntigravityAccountUsage({ ...request, signal: options.signal })
  }
  return readSessionAccountUsage(request)
}

it('preserves the live Codex account on a shared home', async () => {
  expect(await read('codex')).toMatchObject({
    status: 'ok',
    account: { kind: 'shared', email: 'live@example.test' }
  })
})
it('names the selected Claude account even without OAuth usage', async () => {
  expect(await read('claude')).toMatchObject({
    status: 'ok',
    account: { kind: 'managed', email: 'next@example.test' },
    rateLimits: { status: 'unavailable', provider: 'claude' }
  })
})
it('skips login discovery on EACCES while keeping enterprise billing', async () => {
  const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
  vaultStat.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
  expect(await read('antigravity', null, login.email)).toMatchObject({
    account: { kind: 'unknown', reason: 'unreadable' },
    rateLimits: { status: 'unavailable' }
  })
  expect(await read('antigravity', null, login.email, { business: true })).toMatchObject({
    account: { kind: 'billing', method: 'oauth-business' },
    rateLimits: { status: 'unavailable' }
  })
  expect(discovery.shell).not.toHaveBeenCalled()
  expect(discovery.list).not.toHaveBeenCalled()
})

it('ignores stale quota without agy and preserves enterprise billing on discovery errors', async () => {
  discovery.resolve.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('unreadable'))
  expect(await read('antigravity', null, login.email)).toMatchObject({
    account: { kind: 'unknown', reason: 'unreadable' },
    rateLimits: { status: 'unavailable' }
  })
  expect(await read('antigravity', null, login.email, { business: true })).toMatchObject({
    account: { kind: 'billing', method: 'oauth-business' },
    rateLimits: { status: 'unavailable' }
  })
  expect(discovery.list).not.toHaveBeenCalled()
})

it('treats a vault with no saved accounts as missing before reading the login', async () => {
  vaultStat.mockResolvedValueOnce(undefined)
  discovery.selection.mockResolvedValueOnce({ selectedAccountId: null, accountIds: [] })
  discovery.resolve.mockResolvedValueOnce(null)
  expect(await read('antigravity', null, login.email)).toMatchObject({
    account: { kind: 'unknown', reason: 'unreadable' },
    rateLimits: { status: 'unavailable' }
  })
  expect(discovery.resolve).toHaveBeenCalledOnce()
  expect(discovery.list).not.toHaveBeenCalled()
})

it('stops discovery before listing accounts when cancelled', async () => {
  const controller = new AbortController()
  discovery.resolve.mockImplementationOnce(async () => {
    controller.abort()
    return '/shell-only/agy'
  })
  expect(await read('antigravity', null, login.email, { signal: controller.signal })).toEqual({
    status: 'failed'
  })
  expect(discovery.list).not.toHaveBeenCalled()
})

it('uses the login shell for guest identity and keeps host quota out of the guest', async () => {
  route.guest = true
  expect(await read('antigravity', null, login.email)).toMatchObject({
    account: { kind: 'shared', email: login.email },
    rateLimits: { status: 'unavailable' }
  })
  expect(discovery.shell).toHaveBeenCalledWith()
})

it('never shows another login’s quota beside the selected Antigravity account', async () => {
  vaultStat.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
  vi.spyOn(AGY_HOST_SELECTION, 'target').mockReturnValue('next')
  expect(await read('antigravity')).toMatchObject({
    status: 'ok',
    account: { kind: 'managed', email: 'next@example.test' },
    rateLimits: { status: 'unavailable', session: null, weekly: null }
  })
  expect(discovery.shell).not.toHaveBeenCalled()
  expect(await read('antigravity', 'next')).toMatchObject({
    rateLimits: { status: 'ok', session: { utilization: 25 } }
  })
})

it('requires both direct login emails to match before showing cached quota', async () => {
  vi.spyOn(AGY_HOST_SELECTION, 'target').mockReturnValue(null)
  expect(await read('antigravity', null)).toMatchObject({
    account: { kind: 'shared', email: 'old@example.test' },
    rateLimits: { status: 'unavailable' }
  })
  expect(await read('antigravity', null, 'OLD@example.test')).toMatchObject({
    rateLimits: { status: 'ok' }
  })
  login.email = null
  expect(await read('antigravity', null, 'old@example.test')).toMatchObject({
    account: { kind: 'unknown' },
    rateLimits: { status: 'unavailable' }
  })
})

it('keeps the system account when its launch folder has a trailing separator', async () => {
  route.system = true
  expect(await read('claude')).toMatchObject({
    account: { kind: 'system', email: 'system@example.test' }
  })
})

it('reads a guest default login from the home directory without a profile router', async () => {
  const home = await mkdtemp(join(tmpdir(), 'usage-guest-'))
  try {
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.clearAllMocks()
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    route.home = join(home, '.claude')
    route.guest = true
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'guest@example.test' } })
    )
    expect(await read('claude')).toMatchObject({
      account: { kind: 'shared', email: 'guest@example.test' },
      rateLimits: { status: 'unavailable' }
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('discards quota when the system login changes during the read', async () => {
  route.system = true
  route.change = true
  expect(await read('claude')).toEqual({ status: 'failed' })
})
it.each(['whileResolving', 'whileReadingCredentials'] as const)(
  'sends no request for a chat read during which OAuth usage was turned off (%s)',
  async (moment) => {
    const sends = await sendsAroundStop(moment)
    expect(sends.stopped).toEqual({ usage: 0, profile: 0 })
    expect(sends.next).toEqual({ usage: 1, profile: 1 })
  }
)
it.each([
  ['whileResolving', false],
  ['whileResolving', true],
  ['whileReadingCredentials', false],
  ['whileReadingCredentials', true]
] as const)(
  'answers a chat read stopped by turning usage off with no error (%s, cached: %s)',
  async (moment, cached) => {
    const dir = await mkdtemp(join(tmpdir(), 'usage-stop-'))
    try {
      route.home = dir
      route.system = true
      route.cachedAt = cached ? Number.MAX_SAFE_INTEGER : 0
      await writeFile(join(dir, '.claude.json'), '{}')
      const { result } = await sendsAroundStop(moment)
      expect(result).toMatchObject({
        status: 'ok',
        account: { kind: 'system', email: 'system@example.test' },
        rateLimits: cached
          ? { status: 'ok', session: { utilization: 25 } }
          : { status: 'unavailable', error: 'Usage appears when a Claude session runs.' }
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
)
it.each([
  ['answer', 200, { status: 'ok', session: { usedPercent: 12 } }],
  ['failure', 500, { status: 'error' }]
] as const)(
  'keeps the usage %s of a chat read when usage is turned off after its request went out',
  async (_name, usageStatus, rateLimits) => {
    const dir = await mkdtemp(join(tmpdir(), 'usage-stop-'))
    try {
      route.home = dir
      route.system = true
      await writeFile(join(dir, '.claude.json'), '{}')
      const { result, stopped } = await sendsAroundStop('whileSendingUsage', usageStatus)
      expect(stopped.usage).toBe(1)
      expect(result).toMatchObject({ status: 'ok', rateLimits })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
)
async function sendsAroundStop(
  moment: 'whileResolving' | 'whileReadingCredentials' | 'whileSendingUsage',
  usageStatus = 200
) {
  const sends = { usage: 0, profile: 0 }
  setMainHttpClient({
    fetch: async (url) => {
      const isProfile = url.includes('/api/oauth/profile')
      sends[isProfile ? 'profile' : 'usage'] += 1
      if (!isProfile) {
        route.whileSendingUsage()
      }
      return Response.json(
        isProfile
          ? { organization: { organization_type: 'claude_pro' } }
          : { five_hour: { utilization: 12 } },
        { status: isProfile ? 200 : usageStatus }
      )
    },
    proxySession: () => null
  })
  route.realFetch = true
  route.change = true
  try {
    route[moment] = stopClaudeOAuthUsage
    const result = await read('claude')
    await claudeProfilePlanLookupsForTest()
    const stopped = { ...sends }
    route[moment] = () => {}
    await read('claude')
    await claudeProfilePlanLookupsForTest()
    return { result, stopped, next: { ...sends } }
  } finally {
    setMainHttpClient(null)
    clearClaudeUsageAdmissionForTests()
    clearClaudeProfilePlanCacheForTest()
  }
}
it('uses inherited billing flags but ignores inherited folder pins', async () => {
  route.system = true
  route.inherited = '/other'
  vi.clearAllMocks()
  vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '1')
  expect(await read('claude')).toMatchObject({ account: { kind: 'billing', method: 'apiKey' } })
  vi.clearAllMocks()
  vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '0')
  expect(await read('claude')).toMatchObject({
    account: { kind: 'system', email: 'system@example.test' }
  })
})

it('only reuses system quota newer than the login file revision', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-login-'))
  try {
    route.home = dir
    route.system = true
    await writeFile(
      join(dir, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: route.email } })
    )
    route.cachedAt = 1
    expect(await read('claude')).toMatchObject({ rateLimits: { status: 'unavailable' } })
    route.cachedAt = Number.MAX_SAFE_INTEGER
    expect(await read('claude')).toMatchObject({ rateLimits: { status: 'ok' } })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
