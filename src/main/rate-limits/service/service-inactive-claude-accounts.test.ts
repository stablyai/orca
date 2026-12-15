import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))
import { afterEach, expect, it, vi } from 'vitest'
import { OAuthUsageError } from '../providers/claude/claude-oauth-usage-error'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { accountCoolingDownOrSpent } from '../../runtime/agent-session/installation/usage-limit-usable-account'
import { selectedUsageIds } from './service-types'
import { RateLimitService } from './rate-limit-service'

const credentials = vi.hoisted(() => ({
  token: 'expired-token',
  expiresAt: Date.parse('2026-11-28T11:00:00Z')
}))

vi.mock('../providers/claude/claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({
    token: credentials.token,
    accessTokenExpiresAt: credentials.expiresAt,
    hasRefreshableCredentials: true,
    source: 'credentials-file'
  }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))
vi.mock('../providers/claude/claude-oauth-usage-request', () => ({
  fetchClaudeOAuthUsage: vi.fn()
}))
vi.mock('../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    accountUsagePreparation: (id: string) => ({
      configDir: `/accounts/${id}`,
      envPatch: { CLAUDE_CONFIG_DIR: `/accounts/${id}` },
      provenance: 'managed'
    })
  }),
  getClaudeWslProfileRouter: () => null
}))

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const start = Date.parse('2026-11-28T12:00:00Z')

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
  credentials.token = 'expired-token'
  credentials.expiresAt = Date.parse('2026-11-28T11:00:00Z')
})

it('does not re-send an inactive account token the usage server rejected', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(
    new OAuthUsageError('OAuth API returned 401', 401, true)
  )
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  for (let pass = 0; pass < 3; pass++) {
    vi.setSystemTime(start + pass * 61_000)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)
  const { inactiveClaudeAccounts } = await service.getState()
  expect(inactiveClaudeAccounts[0]?.rateLimits?.usageMetadata?.failureKind).toBe('stale-token')

  // An explicit forced refresh bypasses the per-read rejected-token hold and renews it on 401.
  vi.setSystemTime(start + 180_000)
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[1]?.[0]).toBe('expired-token')

  // A wrongly stored expiry still gets one try an hour after the renewed rejection.
  vi.setSystemTime(start + 3_780_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)

  credentials.token = 'refreshed-token'
  vi.setSystemTime(start + 3_841_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(4)
  expect(vi.mocked(fetchClaudeOAuthUsage).mock.calls[3]?.[0]).toBe('refreshed-token')
})

it.each([
  [
    'a server error',
    new OAuthUsageError('OAuth API returned 500', 500, false),
    credentials.expiresAt
  ],
  [
    'a missing scope',
    new OAuthUsageError('requires user:profile scope', 403, true),
    credentials.expiresAt
  ],
  [
    'a 401 before the stored expiry',
    new OAuthUsageError('OAuth API returned 401', 401, true),
    start + 3_600_000
  ]
])('keeps re-sending an inactive account token after %s', async (_label, error, expiresAt) => {
  vi.useFakeTimers()
  credentials.expiresAt = expiresAt
  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValue(error)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  for (let pass = 0; pass < 2; pass++) {
    vi.setSystemTime(start + pass * 61_000)
    await service.fetchInactiveClaudeAccountsOnOpen()
  }
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
})

it('forces retry past retryAtMs holds and coalesces concurrent forced refreshes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  const service = new RateLimitService()
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])

  vi.mocked(fetchClaudeOAuthUsage).mockRejectedValueOnce(
    new OAuthUsageError('Claude usage is rate limited right now.', 429, true, 300_000)
  )
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Non-forced open respects active Retry-After.
  vi.setSystemTime(start + 61_000)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(1)

  // Forced refresh bypasses active Retry-After directly.
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: { usedPercent: 40, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 61_500,
    error: null,
    status: 'ok'
  })
  await service.fetchInactiveClaudeAccountsOnOpen(false, true)
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(40)

  // Forced refresh arriving mid-non-forced pass queues a single forced pass and resolves per pass.
  const nonForcedPass = Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>()
  vi.mocked(fetchClaudeOAuthUsage)
    .mockImplementationOnce(() => nonForcedPass.promise)
    .mockResolvedValueOnce({
      provider: 'claude',
      session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: start + 123_000,
      error: null,
      status: 'ok'
    })
  vi.setSystemTime(start + 122_000)
  const regular = service.fetchInactiveClaudeAccountsOnOpen(false, false)
  const forced1 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  const forced2 = service.fetchInactiveClaudeAccountsOnOpen(false, true)
  nonForcedPass.resolve({
    provider: 'claude',
    session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 122_500,
    error: null,
    status: 'ok'
  })
  await Promise.all([regular, forced1, forced2])
  expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(4)
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent
  ).toBe(25)
})

it.each([429, 503])(
  'retains B through selection, canceled previews and first fetch failure %i',
  async (status) => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
    const service = new RateLimitService()
    const slot = { accountId: 'b', runtime: 'host', wslDistro: null } as const
    const session = { usedPercent: 40, windowMinutes: 300, resetsAt: null, resetDescription: null }
    const spent = {
      provider: 'claude',
      session,
      weekly: null,
      fableWeekly: { ...session, usedPercent: 100 },
      updatedAt: start,
      status: 'ok',
      error: null,
      usageMetadata: { readingAccount: slot }
    } as const
    let active = 'a'
    let roster = [{ id: 'b' }]
    service.setInactiveClaudeAccountsResolver((selected) => {
      const ids = selectedUsageIds({ host: active, wsl: {} }, roster, 'default', selected)
      return roster.filter((a) => !ids.has(a.id))
    })
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof fetchClaudeOAuthUsage>>>()
    const started = Promise.withResolvers<void>()
    vi.mocked(fetchClaudeOAuthUsage)
      .mockResolvedValueOnce(spent)
      .mockImplementationOnce(() => {
        started.resolve()
        return pending.promise
      })
    await service.fetchInactiveClaudeAccountsOnOpen()
    const preview = service.fetchInactiveClaudeAccountsOnOpen(false, true)
    await started.promise
    const check = () => {
      const readings = service.cachedAccountUsage('claude', true)
      for (const order of [
        ['sonnet', 'fable'],
        ['fable', 'sonnet']
      ]) {
        for (const model of order) {
          expect(
            accountCoolingDownOrSpent('b', 'b', undefined, readings, start, undefined, start, model)
          ).toBe(model === 'fable' ? null : undefined)
        }
      }
      expect([...readings.values()][0]).toMatchObject({
        session: { usedPercent: 40 },
        fableWeekly: { usedPercent: 100 },
        updatedAt: start
      })
    }
    for (const next of ['b', 'c', 'b']) {
      const prior = active
      active = next
      const { rateLimits } = await service.getStateForAccountStream()
      expect(rateLimits.inactiveClaudeAccounts.map((a) => a.accountId)).toEqual(
        active === 'b' ? [] : ['b']
      )
      check()
      const state = await service.refreshForClaudeAccountChange(prior, undefined, {
        skipFetch: true
      })
      expect(state.claude).toBeNull()
      expect(service.usageReadingAccount('claude')).toBeNull()
      check()
    }
    pending.resolve({ ...spent, fableWeekly: null, updatedAt: start + 1 })
    await preview
    check()
    expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(2)
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir: '/accounts/b',
      envPatch: { CLAUDE_CONFIG_DIR: '/accounts/b' },
      provenance: 'managed',
      readingAccount: slot
    }))
    vi.setSystemTime(start + 1000)
    vi.mocked(fetchClaudeOAuthUsage).mockRejectedValueOnce(
      status === 429 ? new OAuthUsageError('429', 429, true, 300000) : new Error('offline')
    )
    const after = await service.refreshClaudeForTarget(undefined, true)
    expect(after.claude?.status).toBe('error')
    expect(fetchClaudeOAuthUsage).toHaveBeenCalledTimes(3)
    check()
    await service.refreshForClaudeAccountChange('b', undefined, { skipFetch: true })
    roster = []
    await service.getStateForAccountStream()
    expect(service.cachedAccountUsage('claude', true).size).toBe(0)
  }
)

it.each(['host', 'wsl', 'other distro', 'default'] as const)(
  'retains only the selected Codex slot on %s',
  async (mode) => {
    const service = new RateLimitService()
    const system = HOST_SYSTEM_DEFAULT_USAGE_IDS.codex
    const accountId = mode === 'default' ? null : 'b'
    const id = accountId ?? system
    const readingAccount =
      mode === 'host' || mode === 'default'
        ? { accountId, runtime: 'host' as const, wslDistro: null }
        : { accountId, runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    let selected = false
    service.setInactiveCodexAccountsResolver((slots) => {
      if (selected) {
        selectedUsageIds(
          {
            host: readingAccount.runtime === 'host' ? accountId : 'a',
            wsl:
              readingAccount.runtime === 'wsl' ? { [mode === 'wsl' ? 'Ubuntu' : 'Debian']: id } : {}
          },
          [{ id }],
          system,
          slots
        )
        return []
      }
      return [
        {
          id,
          readingAccount,
          resolveHome: () => ({ kind: 'ready', managedHomePath: '/accounts/b' })
        }
      ]
    })
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce({
      provider: 'codex',
      session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: start,
      status: 'ok',
      error: null,
      usageMetadata: { readingAccount }
    })
    await service.fetchInactiveCodexAccountsOnOpen()
    selected = true
    const state = await service.refreshForCodexAccountChange('a', undefined, { skipFetch: true })
    expect(state.inactiveCodexAccounts).toEqual([])
    expect(service.cachedAccountUsage('codex', true).size).toBe(mode === 'other distro' ? 0 : 1)
    service.evictInactiveCodexCache(id)
    expect(service.cachedAccountUsage('codex', true).size).toBe(0)
  }
)
