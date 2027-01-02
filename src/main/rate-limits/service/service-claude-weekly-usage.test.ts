import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  LOCAL_USAGE_READINGS_HOST_ID
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import { resolveInactiveClaudeAccounts } from '../inactive-claude-accounts'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { RateLimitService } from './rate-limit-service'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import { applyStalePolicy } from './service-result-policy'

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const START = 1_700_000_000_000

function weeklyMeter() {
  const resetsAt = START + 3_600_000
  const configDir = '/fixture/claude'
  const provenance = 'profile:fixture'
  vi.useFakeTimers()
  vi.setSystemTime(START)
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'claude' ? 'enabled' : 'disabled'
  )
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir },
    provenance
  }))
  const check = async (usedPercent: number) => {
    vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce({
      provider: 'claude',
      session: null,
      weekly: { usedPercent, windowMinutes: 10080, resetsAt, resetDescription: null },
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: { authProvenance: provenance }
    })
    await service.refresh(['claude'])
  }
  const post = (sessionId: string, used_percentage: number, turnEndedAt?: number) =>
    service.ingestLiveClaudeRateLimits({
      turnEndedAt,
      sessionId,
      configDir,
      durationMs: 600_000,
      fiveHour: null,
      sevenDay: { used_percentage, resets_at: resetsAt }
    })

  onTestFinished(() => {
    service.stop()
    vi.useRealTimers()
  })
  const used = async () => (await service.getState()).claude?.weekly?.usedPercent
  return { service, post, check, used }
}

it('keeps a checked Claude credit across idle posts until a terminal observes new usage', async () => {
  const { service, post, check, used } = weeklyMeter()
  await check(20)
  vi.setSystemTime(START + 60_000)
  // First posts after restart establish each terminal's baseline.
  post('idle', 99)
  post('active', 97)
  expect(await used()).toBe(20)
  post('active', 100)
  expect(await used()).toBe(100)

  vi.setSystemTime(START + 120_000)
  await check(0)
  vi.setSystemTime(START + 180_000)
  post('active', 100)
  post('idle', 98, START + 90_000)
  expect((await service.getState()).claude).toMatchObject({
    weekly: { usedPercent: 0 },
    updatedAt: START + 120_000
  })
})

it('keeps a small live lead for five minutes from the change even across repeats', async () => {
  const { post, check, used } = weeklyMeter()
  await check(97)
  post('a', 97)
  post('a', 100)
  vi.setSystemTime(START + 30_000)
  await check(99)
  expect(await used()).toBe(100)
  vi.setSystemTime(START + 60_000)
  await check(100)
  vi.setSystemTime(START + 240_000)
  post('a', 100)
  vi.setSystemTime(START + 360_000)
  await check(99)
  expect(await used()).toBe(99)
})

it('keeps only spent dated future Claude windows past the stale threshold', () => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  onTestFinished(() => {
    vi.useRealTimers()
  })

  const slot = { accountId: 'acct-a', runtime: 'host' as const, wslDistro: null }
  const win = (usedPercent: number, windowMinutes: number, resetsAt: number | null) => ({
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  })
  const previous: ProviderRateLimits = {
    provider: 'claude',
    session: win(45, 300, START + 7_200_000),
    weekly: win(100, 10080, START + 172_800_000),
    fableWeekly: win(100, 10080, null),
    extraUsage: {
      enabled: true,
      disabledReason: null,
      resetsAt: null,
      unit: 'currency',
      balance: null,
      currencyCode: 'USD',
      spent: 9.5,
      spendLimit: null,
      spentPercent: null
    },
    updatedAt: START - 7_200_000,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'oauth', authProvenance: 'profile:acct-a', readingAccount: slot }
  }
  const failure: ProviderRateLimits = {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: START,
    error: 'Network failed',
    status: 'error',
    usageMetadata: {
      failureKind: 'network',
      authProvenance: 'profile:acct-a',
      attemptedAccount: slot
    }
  }

  expect(applyStalePolicy(failure, previous)).toMatchObject({
    status: 'error',
    updatedAt: previous.updatedAt,
    session: null,
    weekly: previous.weekly,
    fableWeekly: null,
    extraUsage: null,
    usageMetadata: { readingAccount: slot, failureKind: 'network', lastSuccessfulSource: 'oauth' }
  })
  // Without a spent dated future window, extraUsage cannot keep stale data.
  expect(applyStalePolicy(failure, { ...previous, weekly: null })).toEqual(failure)
  // Working overage carries turns; nulling extraUsage must not turn it into a spent veto.
  expect(
    applyStalePolicy(failure, {
      ...previous,
      extraUsage: {
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unit: 'credits',
        balance: 50,
        unlimited: false
      }
    })
  ).toEqual(failure)
  // Hard-clear auth errors still drop spent windows immediately.
  const signedOut: ProviderRateLimits = {
    ...failure,
    usageMetadata: { ...failure.usageMetadata, failureKind: 'missing-credentials' }
  }
  expect(applyStalePolicy(signedOut, previous)).toMatchObject({
    session: null,
    weekly: null,
    usageMetadata: { failureKind: 'missing-credentials' }
  })
})

it('hydrates eligible inactive Claude accounts from persisted readings on start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-claude-hydrate-'))
  const filePath = join(dir, 'orca-usage-readings.json')
  const s = (ms: number) => Math.floor(ms / 1000)
  const k = (id: string, w: string) =>
    buildUsageReadingSeriesKey(LOCAL_USAGE_READINGS_HOST_ID, 'claude', id, w)
  const pt = (offsetMs: number, used: number, resetOffsetMs: number | null) =>
    [s(START + offsetMs), used, resetOffsetMs === null ? null : s(START + resetOffsetMs)] as const
  writeFileSync(
    filePath,
    JSON.stringify({
      version: 1,
      series: {
        [k('acct-host', 'session')]: { windowMinutes: 300, points: [pt(-600_000, 100, 7_200_000)] },
        [k('acct-host', 'weekly')]: {
          windowMinutes: 10080,
          points: [pt(-1_800_000, 92, 86_400_000), pt(-300_000, 96, 86_400_000)]
        },
        [k('acct-wsl', 'session')]: { windowMinutes: 300, points: [pt(-600_000, 50, 3_600_000)] },
        [k('acct-wsl-nodistro', 'session')]: {
          windowMinutes: 300,
          points: [pt(-600_000, 80, 3_600_000)]
        },
        [k('default', 'session')]: { windowMinutes: 300, points: [pt(-600_000, 100, 3_600_000)] },
        [k('acct-signed-out', 'session')]: {
          windowMinutes: 300,
          points: [pt(-600_000, 100, 3_600_000)]
        },
        [k('acct-pre-reauth', 'session')]: {
          windowMinutes: 300,
          points: [pt(-600_000, 100, 3_600_000)]
        },
        [k('acct-superseded', 'session')]: {
          windowMinutes: 300,
          points: [pt(-1_800_000, 100, 7_200_000), pt(-600_000, 20, null)]
        }
      }
    }),
    'utf-8'
  )

  const store = new UsageReadingsStore(filePath, { now: () => START })
  await store.getSnapshot()
  vi.useFakeTimers()
  vi.setSystemTime(START)
  const service = new RateLimitService()
  onTestFinished(() => {
    service.stop()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  const acct = (
    id: string,
    extra: {
      managedAuthRuntime?: 'host' | 'wsl'
      wslDistro?: string | null
      lastAuthenticatedAt?: number
      signedOutAt?: number
    } = {}
  ) => ({
    ...extra,
    id,
    email: `${id}@example.test`,
    managedAuthPath: '',
    authMethod: 'subscription-oauth' as const,
    createdAt: START - 7_200_000,
    updatedAt: START - 7_200_000,
    lastAuthenticatedAt: extra.lastAuthenticatedAt ?? START - 3_600_000
  })
  const settings = {
    claudeManagedAccounts: [
      acct('acct-active'),
      acct('acct-host'),
      acct('acct-wsl', { managedAuthRuntime: 'wsl', wslDistro: 'Ubuntu' }),
      acct('acct-wsl-nodistro', { managedAuthRuntime: 'wsl', wslDistro: null }),
      acct('acct-signed-out', { signedOutAt: START - 1_800_000 }),
      acct('acct-pre-reauth', { lastAuthenticatedAt: START - 300_000 }),
      acct('acct-superseded')
    ],
    activeClaudeManagedAccountId: 'acct-active',
    activeClaudeManagedAccountIdsByRuntime: { host: 'acct-active', wsl: {} }
  }
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'claude' ? 'enabled' : 'disabled'
  )
  service.setReadingsStore(store)
  service.setInactiveClaudeAccountsResolver((shown) =>
    resolveInactiveClaudeAccounts(settings, shown)
  )

  const hydrated = new Promise<void>((resolve) => {
    const off = service.onUsageRevision(() => {
      off()
      resolve()
    })
  })
  service.start({ fetchImmediately: false })
  await hydrated

  const state = await service.getState()
  expect(state.inactiveClaudeAccounts.map((a) => a.accountId).sort()).toEqual([
    'acct-host',
    'acct-wsl'
  ])
  expect(
    state.inactiveClaudeAccounts.find((a) => a.accountId === 'acct-host')?.rateLimits
  ).toMatchObject({
    status: 'ok',
    updatedAt: START - 300_000,
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: START + 7_200_000 },
    weekly: { usedPercent: 96, windowMinutes: 10080, resetsAt: START + 86_400_000 },
    usageMetadata: {
      readingAccount: { accountId: 'acct-host', runtime: 'host', wslDistro: null },
      authProvenance: 'profile:acct-host',
      hydrated: true
    }
  })
  expect(
    state.inactiveClaudeAccounts.find((a) => a.accountId === 'acct-wsl')?.rateLimits
  ).toMatchObject({
    status: 'ok',
    usageMetadata: {
      readingAccount: { accountId: 'acct-wsl', runtime: 'wsl', wslDistro: 'Ubuntu' },
      authProvenance: 'profile:acct-wsl:wsl:Ubuntu',
      hydrated: true
    }
  })

  // A live fetch started before hydration must win when hydration lands mid-flight.
  const raceService = new RateLimitService()
  const raceStore = new UsageReadingsStore(filePath, { now: () => START })
  onTestFinished(() => raceService.stop())
  const snap = await store.getSnapshot(LOCAL_USAGE_READINGS_HOST_ID)
  const hydrateDeferred = Promise.withResolvers<typeof snap>()
  vi.spyOn(raceStore, 'getSnapshot').mockImplementationOnce(() => hydrateDeferred.promise)
  const fetchStarted = Promise.withResolvers<void>()
  const fetchDeferred = Promise.withResolvers<ProviderRateLimits>()
  vi.mocked(fetchInactiveClaudeAccountUsage).mockImplementationOnce(async () => {
    fetchStarted.resolve()
    return fetchDeferred.promise
  })
  raceService.setProviderUsagePolicyResolver((provider) =>
    provider === 'claude' ? 'enabled' : 'disabled'
  )
  raceService.setReadingsStore(raceStore)
  raceService.setInactiveClaudeAccountsResolver(() => [acct('acct-host')])
  const raceHydrated = new Promise<void>((resolve) => {
    const off = raceService.onUsageRevision(() => {
      off()
      resolve()
    })
  })
  raceService.start({ fetchImmediately: false })
  const livePass = raceService.fetchInactiveClaudeAccountsOnOpen(false, true)
  await fetchStarted.promise
  hydrateDeferred.resolve(snap)
  await raceHydrated
  const readHost = async () => {
    const s = await raceService.getState()
    return s.inactiveClaudeAccounts.find((a) => a.accountId === 'acct-host')?.rateLimits ?? null
  }
  const hostHydrated = await readHost()
  expect(hostHydrated?.usageMetadata?.hydrated).toBe(true)
  if (!hostHydrated) {
    throw new Error('expected hydrated host reading')
  }
  expect(
    isIdenticalClaudeObservation(hostHydrated, {
      ...hostHydrated,
      usageMetadata: { ...hostHydrated.usageMetadata, hydrated: undefined }
    })
  ).toBe(false)
  fetchDeferred.resolve({
    ...hostHydrated,
    session: {
      usedPercent: 40,
      windowMinutes: 300,
      resetsAt: START + 7_200_000,
      resetDescription: null
    },
    usageMetadata: {
      source: 'oauth',
      readingAccount: { accountId: 'acct-host', runtime: 'host', wslDistro: null },
      authProvenance: 'profile:acct-host'
    }
  })
  await livePass
  const afterRace = await readHost()
  expect(afterRace).toMatchObject({
    session: { usedPercent: 40 },
    usageMetadata: { source: 'oauth' }
  })
  expect(afterRace?.usageMetadata?.hydrated).toBeUndefined()
})
