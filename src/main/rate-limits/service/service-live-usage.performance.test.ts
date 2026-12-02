import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AccountUsageUpdate } from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { providerLiveUsageAccounts } from '../../providers/accounts/provider-live-usage-accounts'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { hasMiniMaxSessionCookie } from '../../minimax/minimax-cookie-store'
import { RateLimitService } from './rate-limit-service'

vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: vi.fn(async () => false)
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))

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

function codex(percent: number, reset = resetsAt) {
  return {
    rateLimits: { primary: { usedPercent: percent, windowDurationMins: 300, resetsAt: reset } }
  }
}

// Guard #55174: launch attribution and a changed row without provider, credential or roster reads.
it('applies reports to the launch account until that home is reauthenticated', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const service = new RateLimitService()
  try {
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
    const codexSelected =
      'bindCodexRateLimits' in service && typeof service.bindCodexRateLimits === 'function'
        ? service.bindCodexRateLimits(selected)
        : undefined
    const codexUnselected =
      'bindCodexRateLimits' in service && typeof service.bindCodexRateLimits === 'function'
        ? service.bindCodexRateLimits(unselected)
        : undefined
    const batches: AccountUsageUpdate[][] = []
    service.onUsageChange((updates) => batches.push(updates))
    roster.mockClear()
    vi.mocked(hasMiniMaxSessionCookie).mockClear()

    claudeSelected?.(claude(selected, 17))
    codexSelected?.(codex(17))
    claudeUnselected?.(claude(unselected, 69))
    codexUnselected?.(codex(69))
    claudeUnselected?.(claude(unselected, 71))
    codexUnselected?.(codex(71))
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
    expect(batches[0]).toEqual([
      expected('claude', null, 17),
      expected('codex', null, 17),
      expected('claude', 'team', 71),
      expected('codex', 'team', 71)
    ])

    claudeUnselected?.(claude(unselected, 70))
    codexUnselected?.(codex(70))
    claudeUnselected?.(claude(unselected, 99, resetsAt - 3_600))
    codexUnselected?.(codex(99, resetsAt - 3_600))
    active = false
    claudeUnselected?.(claude(unselected, 85))
    codexUnselected?.(codex(85))
    active = true
    revision++
    claudeUnselected?.(claude(unselected, 95))
    codexUnselected?.(codex(95))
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

it('combines a live Codex window with a concurrent poll and fences adopted logins', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const service = new RateLimitService()
  const finishPoll = Promise.withResolvers<ProviderRateLimits>()
  const polling = Promise.withResolvers<void>()
  const incoming = {
    id: 'team',
    email: 'team@example.invalid',
    managedHomePath: unselected,
    lastAuthenticatedAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver only reads the account arrays and selection fields.
  let settings = {
    claudeManagedAccounts: [],
    codexManagedAccounts: [incoming],
    activeCodexManagedAccountId: null,
    activeClaudeManagedAccountId: null
  } as unknown as GlobalSettings
  try {
    service.setProviderUsagePolicyResolver(() => 'enabled')
    service.setInactiveCodexAccountsResolver(() => [
      { id: 'team', resolveHome: () => ({ kind: 'ready', managedHomePath: unselected }) }
    ])
    service.setLiveUsageAccountResolver(providerLiveUsageAccounts(() => settings))
    const report = service.bindCodexRateLimits(unselected)
    report?.({
      rateLimits: {
        ...codex(10).rateLimits,
        secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt }
      }
    })
    vi.mocked(fetchCodexRateLimits).mockImplementationOnce(() => {
      polling.resolve()
      return finishPoll.promise
    })
    const refresh = service.fetchInactiveCodexAccountsOnOpen()
    await polling.promise
    report?.(codex(20))
    const window = (usedPercent: number, windowMinutes: number) => ({
      usedPercent,
      windowMinutes,
      resetsAt: resetsAt * 1_000,
      resetDescription: null
    })
    finishPoll.resolve({
      provider: 'codex',
      session: window(15, 300),
      weekly: window(60, 10_080),
      updatedAt: now,
      error: null,
      status: 'ok'
    })
    await refresh
    const read = async () => (await service.getState()).inactiveCodexAccounts[0]?.rateLimits
    expect(await read()).toMatchObject({
      session: { usedPercent: 20 },
      weekly: { usedPercent: 60 }
    })
    settings = {
      ...settings,
      codexManagedAccounts: [{ ...incoming, email: 'new@example.invalid', updatedAt: 2 }]
    }
    report?.(codex(90))
    expect((await read())?.session?.usedPercent).toBe(20)
    const currentReport = service.bindCodexRateLimits(unselected)
    currentReport?.(codex(30))
    expect((await read())?.session?.usedPercent).toBe(30)

    currentReport?.({ rateLimits: { credits: { hasCredits: true, balance: '200' } } })
    currentReport?.({ rateLimits: { credits: { hasCredits: true, balance: '150' } } })
    expect((await read())?.extraUsage).toMatchObject({ unit: 'credits', balance: 150 })

    const nextHome = resolve('fixture-next')
    settings = {
      ...settings,
      activeCodexManagedAccountId: 'next',
      codexManagedAccounts: [
        ...settings.codexManagedAccounts,
        { ...incoming, id: 'next', managedHomePath: nextHome }
      ]
    }
    service.bindCodexRateLimits(nextHome)?.(codex(85))
    expect((await service.getState()).codex?.session?.usedPercent).toBe(85)
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(await finishPoll.promise)
    await service.refreshForCodexAccountChange('team')
    expect((await read())?.session?.usedPercent).toBe(30)
  } finally {
    service.stop()
    vi.useRealTimers()
  }
})
