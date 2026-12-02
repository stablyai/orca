import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { usageLimitAccountSources } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { fetchCodexBackendOnlyUsage } from '../providers/codex/codex-backend-only-usage'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/codex/codex-backend-only-usage', () => ({
  fetchCodexBackendOnlyUsage: vi.fn()
}))

const NOW = 1_800_000_000_000

function reading(accountId: string, status: 'ok' | 'error'): ProviderRateLimits {
  const owner = { accountId, runtime: 'host' as const, wslDistro: null }
  return {
    provider: 'codex',
    session:
      status === 'ok'
        ? { usedPercent: 15, windowMinutes: 300, resetsAt: null, resetDescription: null }
        : null,
    weekly: null,
    updatedAt: Date.now(),
    status,
    error: status === 'error' ? 'offline' : null,
    usageMetadata: status === 'ok' ? { readingAccount: owner } : { attemptedAccount: owner }
  }
}

let service: RateLimitService | undefined
afterEach(() => {
  service?.stop()
  vi.restoreAllMocks()
  vi.mocked(fetchCodexBackendOnlyUsage).mockReset()
})

it('gives a later healthy destination a first read ahead of earlier failed retries', async () => {
  let now = NOW
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const quota = (service = new RateLimitService())
  const order: string[] = []
  vi.mocked(fetchCodexBackendOnlyUsage).mockImplementation(async (options) => {
    const id = options?.readingAccount?.accountId ?? ''
    order.push(id)
    return reading(id, id === 'healthy' ? 'ok' : 'error')
  })
  const ask = (id: string) =>
    quota.requestScopedCodexUsage(
      {
        id,
        accountId: id,
        key: id,
        home: `/fixture/${id}`,
        isCurrent: () => true,
        cachedReading: () => null
      },
      NOW
    )
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'healthy']) {
    expect(ask(id)).toBe(true)
  }
  await vi.waitFor(() =>
    expect(quota.readScopedCodexUsage('healthy', 'healthy')?.status).toBe('ok')
  )
  expect(order).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'healthy'])
  expect(ask('a')).toBe(false)

  now += 60_000
  expect(ask('a')).toBe(true)
  await vi.waitFor(() => expect(quota.readScopedCodexUsage('a', 'a')?.updatedAt).toBe(now))
  now += 120_000
  expect(ask('a')).toBe(true)
  await vi.waitFor(() => expect(quota.readScopedCodexUsage('a', 'a')?.updatedAt).toBe(now))
  now += 600_000
  expect(ask('a')).toBe(false)
  expect(order.slice(8)).toEqual(['a', 'a'])
})

it.each([
  { cutoff: 'future', resetOffset: 3_600_000, automatic: true },
  { cutoff: 'future', resetOffset: 3_600_000, automatic: false },
  { cutoff: 'past', resetOffset: -10_000, automatic: true }
])(
  'caps reads at three with a $cutoff reset and automatic continuation $automatic',
  async ({ resetOffset, automatic }) => {
    let now = NOW
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const quota = (service = new RateLimitService())
    const holds = new UsageLimitAccountHolds()
    const home = { variable: 'CODEX_HOME' as const, path: '/fixture/destination' }
    const accountId = 'destination'
    const target = {
      id: accountId,
      accountId,
      key: accountId,
      home: home.path,
      isCurrent: () => true,
      cachedReading: () => null
    }
    const readsAt: number[] = []
    vi.mocked(fetchCodexBackendOnlyUsage).mockImplementation(async () => {
      readsAt.push(now - NOW)
      return {
        ...reading(accountId, 'ok'),
        session: {
          usedPercent: 100,
          windowMinutes: 300,
          resetsAt: NOW + resetOffset,
          resetDescription: null
        }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution only reads these record fields.
    const host = {
      store: {
        getRecord: () => ({
          provider: 'codex',
          location: { wslDistro: null },
          launchedAccount: { fence: 4, accountHome: home },
          lease: { runtimeFence: 4 }
        })
      },
      launchAccountHome: async () => home,
      usageLimitAutoContinue: {
        accountUsage: async () => ({
          scope: accountId,
          requireFreshReading: true,
          account: {
            key: target.key,
            read: () => quota.readScopedCodexUsage(target.id, target.key),
            refresh: (notWithinMs?: number, since?: number) =>
              since !== undefined && quota.requestScopedCodexUsage(target, since, notWithinMs)
          }
        })
      }
    } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
    const cut = { turnItemId: 'turn', turnEndedAt: NOW - 20_000, fence: 3 }
    for (let offset = 0; offset <= 360_000; offset += 10_000) {
      now = NOW + offset
      holds.beginPass(now)
      await holds.attribute('chat', host, cut, now)
      holds.askForQuota('chat', holds.withSwitchReset('chat', cut), now, automatic)
      await vi.dynamicImportSettled()
    }
    expect(readsAt).toEqual([0, 60_000, 180_000])
  }
)

it('retries an attributable native host reading when the active usage target is WSL', async () => {
  let now = NOW
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const quota = (service = new RateLimitService())
  quota.setCodexFetchTarget({ runtime: 'wsl', wslDistro: 'Fixture' })
  const home = { variable: 'CODEX_HOME' as const, path: '/fixture/host' }
  const settings = {
    activeCodexManagedAccountId: 'host',
    codexManagedAccounts: [
      {
        id: 'host',
        email: 'host@example.test',
        managedHomePath: home.path,
        createdAt: NOW,
        updatedAt: NOW,
        lastAuthenticatedAt: NOW,
        managedHomeRuntime: 'host' as const
      }
    ]
  }
  vi.mocked(fetchCodexBackendOnlyUsage)
    .mockImplementationOnce(async () => reading('host', 'error'))
    .mockImplementationOnce(async () => reading('host', 'ok'))
  const { accountUsage } = usageLimitAccountSources({
    rateLimits: () => quota,
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({})
  })
  const scope = await accountUsage('codex', home, { kind: 'managed', id: 'host' })
  expect(scope?.account?.read()).toBeNull()
  expect(scope?.account?.refresh(undefined, NOW)).toBe(true)
  await vi.waitFor(() => expect(scope?.account?.read()?.status).toBe('error'))
  expect(scope?.account?.refresh(undefined, NOW)).toBe(false)
  now += 60_000
  expect(scope?.account?.refresh(undefined, NOW)).toBe(true)
  await vi.waitFor(() => expect(scope?.account?.read()?.status).toBe('ok'))
  expect(vi.mocked(fetchCodexBackendOnlyUsage).mock.lastCall?.[0]).toMatchObject({
    codexHomePath: home.path,
    readingAccount: { accountId: 'host', runtime: 'host', wslDistro: null }
  })
  expect((await quota.getState()).codexTarget).toEqual({ runtime: 'wsl', wslDistro: 'Fixture' })
})

it('keeps an eligible scoped reading when a newer live-session reading belongs to the same account', async () => {
  const quota = (service = new RateLimitService())
  const accountHome = { variable: 'CODEX_HOME' as const, path: '/fixture/destination' }
  const accountId = 'destination'
  const activeSource = { home: accountHome.path, provenance: accountId }
  const http = { ...reading(accountId, 'ok'), updatedAt: NOW }
  const live: ProviderRateLimits = {
    ...http,
    updatedAt: NOW + 1,
    usageMetadata: { ...http.usageMetadata, source: 'live-session' }
  }
  vi.spyOn(quota, 'usageReadingAccount').mockReturnValue(activeSource)
  vi.spyOn(quota, 'usageReading').mockReturnValue(live)
  vi.mocked(fetchCodexBackendOnlyUsage).mockResolvedValue(http)
  const settings = {
    activeCodexManagedAccountId: accountId,
    codexManagedAccounts: [
      {
        id: accountId,
        email: 'destination@example.test',
        managedHomePath: accountHome.path,
        createdAt: NOW,
        updatedAt: NOW,
        lastAuthenticatedAt: NOW
      }
    ]
  }
  const { accountUsage } = usageLimitAccountSources({
    rateLimits: () => quota,
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({})
  })
  const scope = await accountUsage('codex', accountHome, { kind: 'managed', id: accountId })
  expect(scope?.account?.refresh(undefined, NOW)).toBe(true)
  await vi.waitFor(() => expect(scope?.account?.read()).toEqual(http))
})
