import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AccountUsageUpdate } from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { providerLiveUsageAccounts } from '../../providers/accounts/provider-live-usage-accounts'
import { hasMiniMaxSessionCookie } from '../../minimax/minimax-cookie-store'
import { RateLimitService } from './rate-limit-service'

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: vi.fn(async () => false)
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const now = Date.parse('2026-06-02T12:00:00Z')
const resetsAt = now / 1_000 + 3_600
const selected = resolve('fixture-selected')
const unselected = resolve('fixture-unselected')

function claude(home: string, percent: number, reset = resetsAt): ClaudeStatusLineRateLimits {
  return {
    configDir: home,
    fiveHour: { used_percentage: percent, resets_at: reset },
    sevenDay: null
  }
}

// Guard #55174: launch attribution and a changed row without provider, credential or roster reads.
it('applies reports to the launch account until that home is reauthenticated', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const service = new RateLimitService()
  try {
    let experiment = false
    service.setAccountUsageDeltasEnabled(() => experiment)
    let active = true
    let revision = 1
    const request = vi.spyOn(globalThis, 'fetch')
    const accounts = [{ id: 'team', resolveHome: () => ({ kind: 'skip' as const }) }]
    const roster = vi.fn(() => accounts)
    service.setInactiveClaudeAccountsResolver(roster)
    service.setInactiveCodexAccountsResolver(roster)
    service.setProviderUsagePolicyResolver(() => (active ? 'enabled' : 'disabled'))
    if (
      'setLiveUsageAccountResolver' in service &&
      typeof service.setLiveUsageAccountResolver === 'function'
    ) {
      service.setLiveUsageAccountResolver((_provider: string, home: string | null) =>
        home === selected || home === unselected
          ? {
              account: {
                accountId: home === selected ? 'personal' : 'team',
                runtime: 'host',
                wslDistro: null
              },
              credentialRevision: revision,
              selectedOnHost: home === selected
            }
          : undefined
      )
    }
    const claudeSelected =
      'bindClaudeRateLimits' in service && typeof service.bindClaudeRateLimits === 'function'
        ? service.bindClaudeRateLimits(selected, 'personal')
        : undefined
    const claudeUnselected =
      'bindClaudeRateLimits' in service && typeof service.bindClaudeRateLimits === 'function'
        ? service.bindClaudeRateLimits(unselected, 'team')
        : undefined
    expect(claudeUnselected).toBeTypeOf('function')
    const batches: AccountUsageUpdate[][] = []
    service.onUsageChange((updates) => batches.push(updates))
    experiment = false
    claudeUnselected?.(claude(unselected, 99))
    await vi.advanceTimersByTimeAsync(0)
    expect(batches).toEqual([])
    expect((await service.getState()).inactiveClaudeAccounts).toEqual([])
    experiment = true
    roster.mockClear()
    vi.mocked(hasMiniMaxSessionCookie).mockClear()

    claudeSelected?.(claude(selected, 17))
    claudeUnselected?.(claude(unselected, 69))
    claudeUnselected?.(claude(unselected, 71))
    await vi.advanceTimersByTimeAsync(0)

    expect(batches).toHaveLength(1)
    const expected = (provider: string, accountId: string | null, usedPercent: number) =>
      expect.objectContaining({
        provider,
        accountId,
        rateLimits: expect.objectContaining({
          session: expect.objectContaining({ usedPercent }),
          usageMetadata: expect.objectContaining({
            readingAccount: { accountId: accountId ?? 'personal', runtime: 'host', wslDistro: null }
          })
        })
      })
    expect(batches[0]).toEqual([expected('claude', null, 17), expected('claude', 'team', 71)])

    claudeUnselected?.(claude(unselected, 70))
    claudeUnselected?.(claude(unselected, 99, resetsAt - 3_600))
    active = false
    claudeUnselected?.(claude(unselected, 85))
    active = true
    revision++
    claudeUnselected?.(claude(unselected, 95))
    service.ingestLiveClaudeRateLimits(claude(unselected, 99))
    await vi.advanceTimersByTimeAsync(0)
    expect(batches).toHaveLength(1)
    expect(roster).not.toHaveBeenCalled()
    expect(hasMiniMaxSessionCookie).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    service.stop()
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})

function codexFrame(
  rateLimits: Record<string, unknown>,
  observedAt?: number
): { payload: { rateLimits: Record<string, unknown> }; observedAt?: number } {
  return observedAt === undefined
    ? { payload: { rateLimits } }
    : { payload: { rateLimits }, observedAt }
}

it('attributes Codex live usage strictly by account, merges per field by observedAt, and gates behind experiment', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const service = new RateLimitService()
  try {
    let experiment = false
    let active = true
    const homeA = resolve('fixture-codex-a')
    const homeB = resolve('fixture-codex-b')
    let settings: GlobalSettings = {
      ...getDefaultSettings(resolve('fixture-root')),
      activeCodexManagedAccountId: 'acct-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'acct-a', wsl: {} },
      codexManagedAccounts: [
        {
          id: 'acct-a',
          email: 'a@example.test',
          providerAccountId: 'prov-a',
          workspaceAccountId: 'ws-a',
          managedHomePath: homeA,
          managedHomeRuntime: 'host',
          createdAt: now,
          updatedAt: now,
          lastAuthenticatedAt: now
        },
        {
          id: 'acct-b',
          email: 'b@example.test',
          providerAccountId: 'prov-b',
          workspaceAccountId: 'ws-b',
          managedHomePath: homeB,
          managedHomeRuntime: 'host',
          createdAt: now,
          updatedAt: now,
          lastAuthenticatedAt: now
        }
      ]
    }
    const readSettings = vi.fn(() => settings)
    service.setLiveUsageAccountResolver(providerLiveUsageAccounts(readSettings))
    service.setAccountUsageDeltasEnabled(() => experiment)
    service.setProviderUsagePolicyResolver(() => (active ? 'enabled' : 'disabled'))
    const roster = vi.fn(() => [{ id: 'acct-b', resolveHome: () => ({ kind: 'skip' as const }) }])
    service.setInactiveCodexAccountsResolver(roster)
    roster.mockClear()

    const reportA = service.bindCodexRateLimits(homeA)
    const reportB = service.bindCodexRateLimits(homeB)
    expect(reportA).toBeTypeOf('function')
    expect(reportB).toBeTypeOf('function')

    const wakes: string[] = []
    service.onSwitchUsageChanged((provider) => wakes.push(provider))
    const batches: AccountUsageUpdate[][] = []
    service.onUsageChange((updates) => batches.push(updates))

    // Experiment off: zero ingestion, zero resolver reads, zero switch wakes.
    readSettings.mockClear()
    reportA?.(
      codexFrame({
        limitId: 'codex',
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt }
      })
    )
    reportB?.(
      codexFrame({
        limitId: 'codex',
        primary: { usedPercent: 15, windowDurationMins: 300, resetsAt }
      })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(readSettings).not.toHaveBeenCalled()
    expect(wakes).toEqual([])
    expect(batches).toEqual([])
    expect(service.usageReading('codex')).toBeNull()

    // Turn experiment on: existing launch bindings start ingesting.
    experiment = true
    const weeklyReset = resetsAt + 86_400
    reportA?.(
      codexFrame(
        {
          limitId: 'codex',
          planType: 'pro',
          primary: { usedPercent: 40, windowDurationMins: 300, resetsAt },
          secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: weeklyReset },
          credits: { hasCredits: true, unlimited: false, balance: '200' }
        },
        now
      )
    )
    const beforePushB = service.usageReading('codex')
    expect(beforePushB).toMatchObject({
      status: 'ok',
      planType: 'pro',
      session: { usedPercent: 40 },
      weekly: { usedPercent: 30 },
      extraUsage: { balance: 200, enabled: true, unit: 'credits' },
      usageMetadata: {
        source: 'live-session',
        readingAccount: { accountId: 'acct-a', runtime: 'host', wslDistro: null }
      }
    })
    expect(service.usageReadingAccount('codex')?.home).toBe(homeA)

    // Invariant: a push for account B NEVER changes account A's reading.
    reportB?.(
      codexFrame(
        {
          limitId: 'codex',
          planType: 'plus',
          primary: { usedPercent: 95, windowDurationMins: 300, resetsAt },
          secondary: { usedPercent: 80, windowDurationMins: 10080, resetsAt: weeklyReset }
        },
        now
      )
    )
    expect(service.usageReading('codex')).toBe(beforePushB)
    expect((await service.getState()).inactiveCodexAccounts).toMatchObject([
      {
        accountId: 'acct-b',
        rateLimits: {
          planType: 'plus',
          session: { usedPercent: 95 },
          weekly: { usedPercent: 80 },
          usageMetadata: {
            readingAccount: { accountId: 'acct-b', runtime: 'host', wslDistro: null }
          }
        }
      }
    ])

    // Partial frame at t+2000 updates session only; preserves weekly, credits, and planType.
    vi.setSystemTime(now + 2_000)
    reportA?.(
      codexFrame(
        {
          limitId: 'codex',
          primary: { usedPercent: 70, windowDurationMins: 300, resetsAt },
          secondary: null,
          credits: null,
          planType: 'unknown'
        },
        now + 2_000
      )
    )
    expect(service.usageReading('codex')).toMatchObject({
      session: { usedPercent: 70 },
      weekly: { usedPercent: 30 },
      extraUsage: { balance: 200 },
      planType: 'pro'
    })

    // Older frame at t+1000: rejected on session (observed at t+2000), accepted on weekly (observed at t+0).
    reportA?.(
      codexFrame(
        {
          limitId: 'codex',
          primary: { usedPercent: 85, windowDurationMins: 300, resetsAt },
          secondary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: weeklyReset }
        },
        now + 1_000
      )
    )
    expect(service.usageReading('codex')).toMatchObject({
      session: { usedPercent: 70 },
      weekly: { usedPercent: 55 }
    })

    // Stale lower % in same reset window at newer wall clock is rejected; non-core limitId ignored.
    vi.setSystemTime(now + 3_000)
    reportA?.(
      codexFrame(
        {
          limitId: 'codex',
          primary: { usedPercent: 50, windowDurationMins: 300, resetsAt }
        },
        now + 3_000
      )
    )
    reportA?.(
      codexFrame(
        {
          limitId: 'codex_spark',
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt }
        },
        now + 3_000
      )
    )
    expect(service.usageReading('codex')).toMatchObject({
      session: { usedPercent: 70 },
      weekly: { usedPercent: 55 }
    })

    // Credit balance update with unchanged windows is accepted.
    vi.setSystemTime(now + 4_000)
    reportA?.(
      codexFrame(
        {
          limitId: 'codex',
          primary: { usedPercent: 70, windowDurationMins: 300, resetsAt },
          credits: { hasCredits: true, unlimited: false, balance: '150' }
        },
        now + 4_000
      )
    )
    expect(service.usageReading('codex')).toMatchObject({
      session: { usedPercent: 70 },
      weekly: { usedPercent: 55 },
      extraUsage: { balance: 150, enabled: true }
    })

    // Direct login identity adoption invalidates the old callback.
    settings = {
      ...settings,
      codexManagedAccounts: settings.codexManagedAccounts.map((acct) =>
        acct.id === 'acct-a' ? { ...acct, email: 'new-a@example.test' } : acct
      )
    }
    vi.setSystemTime(now + 5_000)
    reportA?.(
      codexFrame(
        {
          limitId: 'codex',
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt }
        },
        now + 5_000
      )
    )
    expect(service.usageReading('codex')?.session?.usedPercent).toBe(70)

    // Switch race: B selected in settings before refreshForCodexAccountChange('acct-a') runs;
    // B's live reading must never be copied into acct-a's inactive cache.
    settings = {
      ...settings,
      activeCodexManagedAccountId: 'acct-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'acct-b', wsl: {} }
    }
    vi.setSystemTime(now + 6_000)
    roster.mockClear()
    reportB?.(
      codexFrame(
        {
          limitId: 'codex',
          primary: { usedPercent: 99, windowDurationMins: 300, resetsAt }
        },
        now + 6_000
      )
    )
    expect(roster).not.toHaveBeenCalled()
    expect(service.usageReading('codex')?.usageMetadata?.readingAccount?.accountId).toBe('acct-b')
    active = false
    await service.refreshForCodexAccountChange('acct-a', { runtime: 'host', wslDistro: null })
    expect(
      (await service.getState()).inactiveCodexAccounts.find((row) => row.accountId === 'acct-a')
    ).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    service.stop()
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})

it.each([100, 1_000])(
  'keeps Codex live usage O(1) per receipt with %i managed accounts and zero new timers',
  async (size) => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const service = new RateLimitService()
    try {
      let experiment = false
      const accounts = Array.from({ length: size }, (_, index) => ({
        id: `codex-${index}`,
        email: `codex-${index}@example.test`,
        providerAccountId: `prov-${index}`,
        workspaceAccountId: `ws-${index}`,
        managedHomePath: resolve(`fixture-codex-scale-${index}`),
        managedHomeRuntime: 'host' as const,
        createdAt: now,
        updatedAt: now,
        lastAuthenticatedAt: now
      }))
      const settings: GlobalSettings = {
        ...getDefaultSettings(resolve('fixture-root')),
        activeCodexManagedAccountId: accounts[0]!.id,
        activeCodexManagedAccountIdsByRuntime: { host: accounts[0]!.id, wsl: {} },
        codexManagedAccounts: accounts
      }
      const readSettings = vi.fn(() => settings)
      const resolver = vi.fn(providerLiveUsageAccounts(readSettings))
      service.setLiveUsageAccountResolver(resolver)
      service.setAccountUsageDeltasEnabled(() => experiment)
      service.setProviderUsagePolicyResolver(() => 'enabled')
      const roster = vi.fn(() => [])
      service.setInactiveCodexAccountsResolver(roster)
      roster.mockClear()

      const reportActive = service.bindCodexRateLimits(accounts[0]!.managedHomePath)
      const reportInactive = service.bindCodexRateLimits(accounts[size - 1]!.managedHomePath)
      expect(reportActive).toBeTypeOf('function')
      expect(reportInactive).toBeTypeOf('function')

      // Flag off: 1,000 reports perform zero resolver lookups.
      resolver.mockClear()
      readSettings.mockClear()
      for (let i = 0; i < 1_000; i += 1) {
        reportInactive?.(
          codexFrame({
            limitId: 'codex',
            primary: { usedPercent: i % 100, windowDurationMins: 300, resetsAt }
          })
        )
      }
      expect(resolver).not.toHaveBeenCalled()
      expect(readSettings).not.toHaveBeenCalled()

      // Flag on: 1,000 reports perform 1,000 O(1) lookups with zero index rebuilds, zero roster calls, zero timers.
      experiment = true
      for (let i = 0; i < 1_000; i += 1) {
        reportInactive?.(
          codexFrame(
            {
              limitId: 'codex',
              primary: { usedPercent: Math.min(100, i % 101), windowDurationMins: 300, resetsAt }
            },
            now + i
          )
        )
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(resolver).toHaveBeenCalledTimes(1_000)
      expect(readSettings).toHaveBeenCalledTimes(1_000)
      expect(roster).not.toHaveBeenCalled()
      expect(service.usageReading('codex')).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      service.stop()
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  }
)
