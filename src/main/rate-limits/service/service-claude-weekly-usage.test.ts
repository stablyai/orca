import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { evaluatePayerDemand } from '#shared/agent-accounts/next-account-in-order'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import {
  getBlockedUsageWindows,
  rateLimitShowsRoom
} from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  LOCAL_USAGE_READINGS_HOST_ID
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import { resolveInactiveClaudeAccounts } from '../inactive-claude-accounts'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { RateLimitService } from './rate-limit-service'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import { applyStalePolicy } from './service-result-policy'
import { STALE_THRESHOLD_MS } from './service-types'

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../../shell-environment/login-shell-environment', async (original) => ({
  ...(await original<object>()),
  resolveLoginShellEnvironment: async () => ({})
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

it.each([
  ['the computer’s own login', 'system', 'Claude Code-credentials/claude-code-user'],
  ['an account that needs a new sign-in', 'profile:unavailable', undefined]
])(
  'reads usage again when %s changes in Windows Credential Manager',
  async (_, provenance, own) => {
    const home = await mkdtemp(join(tmpdir(), 'orca-claude-watch-'))
    const configDir = join(home, '.claude')
    await mkdir(configDir)
    const state = JSON.stringify({ cachedGrowthBookFeatures: { tengu_windows_credman: true } })
    await writeFile(join(own ? home : configDir, '.claude.json'), state)
    const suffix = createHash('sha256').update(configDir).digest('hex').slice(0, 8)
    const target = own ?? `Claude Code-credentials-${suffix}/claude-code-user`
    let entry = '{"claudeAiOauth":{"accessToken":"old"}}'
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    setWindowsSecurityForTests({
      ...createFakeWindowsSecurity(),
      readGenericCredentialAsync: async (name) => (name === target ? Buffer.from(entry) : null)
    })
    const service = new RateLimitService()
    onTestFinished(async () => {
      service.stop()
      vi.useRealTimers()
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      resetWindowsSecurityLoadForTests()
      await rm(home, { recursive: true, force: true })
    })
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'claude' ? 'enabled' : 'disabled'
    )
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir,
      envPatch: {},
      provenance,
      ...(own ? {} : { usageError: 'Sign in again.' })
    }))
    const fetched = vi.mocked(fetchActiveClaudeRateLimits)
    fetched.mockReset().mockImplementation(async () => ({
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: START,
      error: 'Claude usage updates the next time Claude runs.',
      status: 'error',
      usageMetadata: { failureKind: 'stale-token', authProvenance: provenance }
    }))
    await service.refresh(['claude'])
    await service.refreshIfStale()
    expect(fetched).toHaveBeenCalledTimes(1)
    entry = '{"claudeAiOauth":{"accessToken":"new"}}'
    await service.refreshIfStale()
    expect(fetched).toHaveBeenCalledTimes(2)
  }
)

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
  const ser = (windowMinutes: number, ...points: ReturnType<typeof pt>[]) => ({
    windowMinutes,
    points
  })
  writeFileSync(
    filePath,
    JSON.stringify({
      version: 1,
      series: {
        [k('acct-host', 'session')]: ser(300, pt(-600_000, 100, 7_200_000)),
        [k('acct-host', 'weekly')]: ser(
          10080,
          pt(-1_800_000, 92, 86_400_000),
          pt(-300_000, 96, 86_400_000)
        ),
        [k('acct-host', 'fableWeekly')]: ser(10080, pt(-600_000, 100, 86_400_000)),
        [k('acct-wsl', 'session')]: ser(300, pt(-600_000, 50, 3_600_000)),
        [k('acct-wsl-nodistro', 'session')]: ser(300, pt(-600_000, 80, 3_600_000)),
        [k('default', 'session')]: ser(300, pt(-600_000, 100, 3_600_000)),
        [k('acct-signed-out', 'session')]: ser(300, pt(-600_000, 100, 3_600_000)),
        [k('acct-pre-reauth', 'session')]: ser(300, pt(-600_000, 100, 3_600_000)),
        [k('acct-superseded', 'session')]: ser(
          300,
          pt(-1_800_000, 100, 7_200_000),
          pt(-600_000, 20, null)
        )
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
  const hostSlot = { accountId: 'acct-host', runtime: 'host' as const, wslDistro: null }
  const claudeOnly = (provider: string): 'enabled' | 'disabled' =>
    provider === 'claude' ? 'enabled' : 'disabled'
  const nextRevision = (svc: RateLimitService) =>
    new Promise<void>((resolve) => {
      const off = svc.onUsageRevision(() => {
        off()
        resolve()
      })
    })
  const inactiveOf = async (svc: RateLimitService, id: string) => {
    const next = await svc.getState()
    return next.inactiveClaudeAccounts.find((a) => a.accountId === id)?.rateLimits ?? null
  }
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
  service.setProviderUsagePolicyResolver(claudeOnly)
  service.setReadingsStore(store)
  service.setInactiveClaudeAccountsResolver((shown) =>
    resolveInactiveClaudeAccounts(settings, shown)
  )

  const hydrated = nextRevision(service)
  service.start({ fetchImmediately: false })
  await hydrated

  const state = await service.getState()
  expect(state.inactiveClaudeAccounts.map((a) => a.accountId).sort()).toEqual([
    'acct-host',
    'acct-wsl'
  ])
  expect(await inactiveOf(service, 'acct-host')).toMatchObject({
    status: 'ok',
    updatedAt: START - 300_000,
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: START + 7_200_000 },
    weekly: { usedPercent: 96, windowMinutes: 10080, resetsAt: START + 86_400_000 },
    usageMetadata: { readingAccount: hostSlot, authProvenance: 'profile:acct-host', hydrated: true }
  })
  expect(await inactiveOf(service, 'acct-wsl')).toMatchObject({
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
  raceService.setProviderUsagePolicyResolver(claudeOnly)
  raceService.setReadingsStore(raceStore)
  raceService.setInactiveClaudeAccountsResolver(() => [acct('acct-host')])
  const raceHydrated = nextRevision(raceService)
  raceService.start({ fetchImmediately: false })
  const livePass = raceService.fetchInactiveClaudeAccountsOnOpen(false, true)
  await fetchStarted.promise
  hydrateDeferred.resolve(snap)
  await raceHydrated
  const hostHydrated = await inactiveOf(raceService, 'acct-host')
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
      readingAccount: hostSlot,
      authProvenance: 'profile:acct-host'
    }
  })
  await livePass
  const afterRace = await inactiveOf(raceService, 'acct-host')
  expect(afterRace).toMatchObject({
    session: { usedPercent: 40 },
    usageMetadata: { source: 'oauth' }
  })
  expect(afterRace?.usageMetadata?.hydrated).toBeUndefined()

  // Partial live statusline over hydrated data keeps unreported spent windows but drops non-spent.
  service.setAccountUsageDeltasEnabled(() => true)
  service.setLiveUsageAccountResolver(() => ({
    account: hostSlot,
    selectedOnHost: false,
    credentialRevision: 1
  }))
  const postLive = service.bindClaudeRateLimits('/fixture/host', 'acct-host')
  postLive?.({
    sessionId: 'partial',
    configDir: '/fixture/host',
    turnEndedAt: START,
    fiveHour: { used_percentage: 25, resets_at: START + 14_400_000 },
    sevenDay: null
  })
  expect(await inactiveOf(service, 'acct-host')).toMatchObject({
    session: { usedPercent: 25 },
    weekly: null,
    fableWeekly: { usedPercent: 100, resetsAt: START + 86_400_000 },
    usageMetadata: { source: 'live-session' }
  })

  // Mid-load generation bump retries once, and a prior transient error retains hydrated windows.
  const retryService = new RateLimitService()
  const retryStore = new UsageReadingsStore(filePath, { now: () => START })
  onTestFinished(() => retryService.stop())
  const genDeferred = Promise.withResolvers<typeof snap>()
  vi.spyOn(retryStore, 'getSnapshot')
    .mockImplementationOnce(() => genDeferred.promise)
    .mockResolvedValueOnce(snap)
  vi.mocked(fetchInactiveClaudeAccountUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: START,
    error: 'Network failed',
    status: 'error',
    usageMetadata: {
      failureKind: 'network',
      authProvenance: 'profile:acct-host',
      attemptedAccount: hostSlot
    }
  })
  retryService.setProviderUsagePolicyResolver(claudeOnly)
  retryService.setReadingsStore(retryStore)
  retryService.setInactiveClaudeAccountsResolver(() => [acct('acct-host')])
  retryService.start({ fetchImmediately: false })
  await retryService.fetchInactiveClaudeAccountsOnOpen(false, true)
  retryService.evictInactiveClaudeCache('acct-other')
  const retryDone = nextRevision(retryService)
  genDeferred.resolve(snap)
  await retryDone
  expect(await inactiveOf(retryService, 'acct-host')).toMatchObject({
    status: 'error',
    session: { usedPercent: 100 },
    weekly: { usedPercent: 96 },
    usageMetadata: { failureKind: 'network', hydrated: true }
  })
})

it('hydrates sub-100 persisted Claude readings as 99% rather than spent after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-claude-sub100-'))
  const filePath = join(dir, 'orca-usage-readings.json')
  const authAt = START - 3_600_000
  const win = (windowMinutes: number, resetOffsetMs: number) => ({
    usedPercent: 99.6,
    windowMinutes,
    resetsAt: START + resetOffsetMs,
    resetDescription: null
  })
  const writer = new UsageReadingsStore(filePath, { now: () => START })
  writer.recordProviderLimits(
    LOCAL_USAGE_READINGS_HOST_ID,
    {
      provider: 'claude',
      status: 'ok',
      updatedAt: START - 300_000,
      error: null,
      session: win(300, 7_200_000),
      weekly: win(10080, 86_400_000)
    },
    'acct-backup'
  )
  await writer.flush()
  writer.stop()

  vi.useFakeTimers()
  vi.setSystemTime(START)
  const store = new UsageReadingsStore(filePath, { now: () => START })
  const service = new RateLimitService()
  onTestFinished(() => {
    service.stop()
    store.stop()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  service.setProviderUsagePolicyResolver((p) => (p === 'claude' ? 'enabled' : 'disabled'))
  service.setReadingsStore(store)
  service.setInactiveClaudeAccountsResolver(() => [
    { id: 'acct-backup', lastAuthenticatedAt: authAt }
  ])
  const hydrated = new Promise<void>((resolve) => {
    const off = service.onUsageRevision(() => {
      off()
      resolve()
    })
  })
  service.start({ fetchImmediately: false })
  await hydrated

  const reading =
    (await service.getState()).inactiveClaudeAccounts.find((a) => a.accountId === 'acct-backup')
      ?.rateLimits ?? null
  expect(reading).toMatchObject({
    status: 'ok',
    session: { usedPercent: 99 },
    weekly: { usedPercent: 99 },
    usageMetadata: { hydrated: true }
  })
  expect(
    evaluatePayerDemand({ provider: 'claude', scope: 'ordinary' }, reading, START, {
      auth: { lastAuthenticatedAt: authAt },
      staleMs: STALE_THRESHOLD_MS
    })
  ).toEqual({ status: 'unknown' })
})

it('does not mark hydrated Claude windows as blocked until a live reading confirms extra usage', () => {
  const win = (usedPercent: number, windowMinutes: number, resetOffsetMs: number) => ({
    usedPercent,
    windowMinutes,
    resetsAt: START + resetOffsetMs,
    resetDescription: null
  })
  const session = win(30, 300, 7_200_000)
  const weekly = win(100, 10080, 172_800_000)
  const reading = (usageMetadata: ProviderRateLimits['usageMetadata']): ProviderRateLimits => ({
    provider: 'claude',
    session,
    weekly,
    updatedAt: START - 300_000,
    error: null,
    status: 'ok',
    usageMetadata
  })
  const hydrated = usageAfterReset(reading({ hydrated: true }), START)
  expect(getBlockedUsageWindows(hydrated).size).toBe(0)
  expect(rateLimitShowsRoom(hydrated)).toBe(false)

  const live = usageAfterReset(reading({ source: 'oauth' }), START)
  expect(getBlockedUsageWindows(live).get(session)).toBe(weekly)
})
