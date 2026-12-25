import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault
} from '../../antigravity/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/native-credential-codec'
import { credential as googleCredential } from '../../antigravity/native-account-test-fixtures'
import { resolveAgySwitchCandidate } from '../../providers/accounts/automatic-antigravity-quota-cuts'
import * as usageFetcher from '../providers/antigravity/antigravity-usage-fetcher'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { RateLimitService } from './rate-limit-service'
import { fakeCredential, START } from './service-antigravity-accounts.test-fixture'

vi.mock('../providers/antigravity/antigravity-inactive-account-usage', () => ({
  sweepStaleInactiveAntigravityHomes: async () => {}
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))
vi.mock('../../bf16/bf16-api-key-store', () => ({ hasBf16ApiKey: async () => false }))

const fetchAntigravityRateLimits = vi.fn<typeof usageFetcher.fetchAntigravityRateLimits>()

function antigravityOk(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: {
      usedPercent,
      windowMinutes: 10_080,
      resetsAt: START + 86_400_000,
      resetDescription: null
    },
    buckets: [
      {
        name: 'Gemini models',
        group: 'Gemini models',
        usedPercent,
        windowMinutes: 10_080,
        resetsAt: START + 86_400_000,
        resetDescription: null
      }
    ],
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance: 'host' }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  fetchAntigravityRateLimits.mockReset()
  vi.spyOn(usageFetcher, 'fetchAntigravityRateLimits').mockImplementation(
    fetchAntigravityRateLimits
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('drops mid-fetch keychain changes and unverified host reads without writing default, while keeping pre-read hourly refreshes working', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-mixup-'))
  const aliceCred = fakeCredential('alice@example.com', 'sub-alice', 'ref-alice')
  const bobCred = fakeCredential('bob@example.com', 'sub-bob', 'ref-bob')
  let activeFp = 'fp-alice-1'
  let activeCdat = '20261208133047Z'
  let quietMode: 'keychain' | 'file' | 'null' = 'keychain'
  let activeContents = aliceCred

  let vault: AntigravityAccountVault = {
    selectedAccountId: 'acc-alice',
    accounts: [
      {
        id: 'acc-alice',
        email: 'alice@example.com',
        subject: 'sub-alice',
        authMethod: 'oauth-personal',
        credentials: aliceCred,
        createdAt: START,
        updatedAt: START
      },
      {
        id: 'acc-bob',
        email: 'bob@example.com',
        subject: 'sub-bob',
        authMethod: 'oauth-personal',
        credentials: bobCred,
        createdAt: START,
        updatedAt: START
      }
    ],
    verifiedLogin: {
      fingerprint: 'fp-alice-1',
      createdAt: activeCdat,
      email: 'alice@example.com',
      subject: 'sub-alice',
      authMethod: 'oauth-personal',
      accountId: 'acc-alice',
      expiryRead: true
    }
  }
  const store: AntigravityAccountStore = {
    read: async () => structuredClone(vault),
    write: async (next) => {
      vault = structuredClone(next)
    }
  }
  let holdPrompt: ReturnType<typeof Promise.withResolvers<void>> | null = null
  const readSpy = vi.fn(async () => {
    if (holdPrompt) {
      await holdPrompt.promise
    }
    return parseAntigravityNativeCredential(activeContents)
  })
  const backend: AntigravityCredentialBackend = {
    read: readSpy,
    readWithoutPrompt: async () =>
      quietMode === 'null'
        ? { credential: null }
        : quietMode === 'file'
          ? { credential: parseAntigravityNativeCredential(activeContents) }
          : { fingerprint: activeFp, createdAt: activeCdat, settled: true, stableFrom: 0 },
    write: async (contents) => {
      activeContents = contents
    }
  }
  const accountService = new AntigravityAccountService(store, backend, () => Date.now())
  const readingsStore = new UsageReadingsStore(join(dir, 'orca-usage-readings.json'), {
    now: () => Date.now()
  })
  const rateLimits = new RateLimitService()
  rateLimits.setReadingsStore(readingsStore)
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(accountService)
  )

  const hasDefaultSeries = async () => {
    const snap = await readingsStore.getSnapshot()
    return Object.keys(snap.series).some((k) => k.startsWith('local|antigravity|default|'))
  }

  try {
    // 1. Pre-read hourly in-place refresh (same cdat, new fp): keeps updating acc-alice with 0 Keychain reads and 1 agy run (#60744).
    activeFp = 'fp-alice-2'
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(20))
    const hourly = await rateLimits.refreshAntigravity()
    expect(hourly.antigravity?.weekly?.usedPercent).toBe(20)
    expect(hourly.antigravity?.usageMetadata?.account?.id).toBe('acc-alice')
    expect(readSpy).not.toHaveBeenCalled()
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
    expect(await hasDefaultSeries()).toBe(false)

    // 1b. Mid-fetch fingerprint change (same cdat): drops stale 94%, retries once, updates with 28%.
    fetchAntigravityRateLimits.mockClear()
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce(async () => {
        activeFp = 'fp-alice-3'
        return antigravityOk(94)
      })
      .mockResolvedValueOnce(antigravityOk(28))
    const midFp = await rateLimits.refreshAntigravity()
    expect(midFp.antigravity?.weekly?.usedPercent).toBe(28)
    expect(midFp.antigravity?.usageMetadata?.account?.id).toBe('acc-alice')
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2)
    expect(readSpy).not.toHaveBeenCalled()
    expect(
      vault.accounts.find((a) => a.id === 'acc-alice')?.usage?.[0]?.rateLimits.weekly?.usedPercent
    ).toBe(28)
    expect(await hasDefaultSeries()).toBe(false)

    // 2. Mid-fetch new Keychain item (new cdat): drops 100%, settles unconfirmed in 1 run, never writes default or acc-alice.
    fetchAntigravityRateLimits.mockClear()
    vi.mocked(fetchAntigravityRateLimits).mockImplementationOnce(async () => {
      activeFp = 'fp-new-cdat'
      activeCdat = '20261208160000Z'
      return antigravityOk(100)
    })
    const recreated = await rateLimits.refreshAntigravity()
    expect(recreated.antigravity?.status).toBe('error')
    expect(recreated.antigravity?.weekly).toBeNull()
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
    expect(readSpy).not.toHaveBeenCalled()
    expect(
      vault.accounts.find((a) => a.id === 'acc-alice')?.usage?.[0]?.rateLimits.weekly?.usedPercent
    ).toBe(28)
    expect(await hasDefaultSeries()).toBe(false)

    // 3. Mid-fetch Keychain -> file transition: drops stale 99%, retries once, attributes to bob.
    activeFp = 'fp-alice-2'
    activeCdat = '20261208133047Z'
    fetchAntigravityRateLimits.mockClear()
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce(async () => {
        quietMode = 'file'
        activeContents = bobCred
        return antigravityOk(99)
      })
      .mockResolvedValueOnce(antigravityOk(35))
    const flipped = await rateLimits.refreshAntigravity()
    expect(flipped.antigravity?.weekly?.usedPercent).toBe(35)
    expect(flipped.antigravity?.usageMetadata?.account?.id).toBe('acc-bob')
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2)
    expect(await hasDefaultSeries()).toBe(false)

    // 4. Bug 3: concurrent prompting > 0 skips finish() on host -> drops 88%, settles unconfirmed in 1 run, never writes default.
    quietMode = 'keychain'
    fetchAntigravityRateLimits.mockClear()
    holdPrompt = Promise.withResolvers<void>()
    const readEntered = Promise.withResolvers<void>()
    readSpy.mockImplementationOnce(async () => {
      readEntered.resolve()
      await holdPrompt!.promise
      return parseAntigravityNativeCredential(activeContents)
    })
    const promptingRead = accountService.readCurrentAccount()
    await readEntered.promise
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(88))
    const skipped = await rateLimits.refreshAntigravity()
    expect(skipped.antigravity?.status).toBe('error')
    expect(skipped.antigravity?.weekly).toBeNull()
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
    expect(await hasDefaultSeries()).toBe(false)
    holdPrompt.resolve()
    holdPrompt = null
    await promptingRead

    // 5. Bug 3: login === null with saved accounts on host -> settles unconfirmed BEFORE running agy (0 runs), never writes default.
    quietMode = 'null'
    fetchAntigravityRateLimits.mockClear()
    const noLogin = await rateLimits.refreshAntigravity()
    expect(noLogin.antigravity?.status).toBe('error')
    expect(noLogin.antigravity?.weekly).toBeNull()
    expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()
    expect(await hasDefaultSeries()).toBe(false)

    // 6. P2: genuinely different external login keeps its live quota, without adding to "default" history.
    quietMode = 'file'
    activeContents = googleCredential('charlie', 1, 'charlie@example.com')
    fetchAntigravityRateLimits.mockClear()
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(64))
    const external = await rateLimits.refreshAntigravity()
    expect(external.antigravity?.status).toBe('ok')
    expect(external.antigravity?.weekly?.usedPercent).toBe(64)
    expect(external.antigravity?.usageMetadata?.account).toEqual({
      id: null,
      email: 'charlie@example.com'
    })
    expect(await hasDefaultSeries()).toBe(false)
  } finally {
    holdPrompt?.resolve()
    rateLimits.stop()
    readingsStore.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('settles unconfirmed before running usage on cold snapshot failure while keeping empty-vault and no-recorder behavior', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-cold-'))
  const readingsStore = new UsageReadingsStore(join(dir, 'orca-usage-readings.json'), {
    now: () => Date.now()
  })
  const rateLimits = new RateLimitService()
  rateLimits.setReadingsStore(readingsStore)
  try {
    // Cold start with throwing recorder: settles unconfirmed before running agy, never writes default.
    rateLimits.setAntigravityAccountUsageRecorder({
      readSnapshot: vi.fn().mockRejectedValue(new Error('vault unreadable')),
      finish: vi.fn().mockResolvedValue(null),
      seedCachedUsage: vi.fn().mockResolvedValue([])
    })
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(93))
    const failed = await rateLimits.refreshAntigravity()
    expect(failed.antigravity?.status).toBe('error')
    expect(failed.antigravity?.weekly).toBeNull()
    expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()
    expect(Object.keys((await readingsStore.getSnapshot()).series)).toEqual([])

    // Confirmed empty vault keeps today's behavior.
    rateLimits.setAntigravityAccountUsageRecorder({
      readSnapshot: vi.fn().mockResolvedValue({ accounts: [], login: null }),
      finish: vi.fn().mockResolvedValue(null),
      seedCachedUsage: vi.fn().mockResolvedValue([])
    })
    const empty = await rateLimits.refreshAntigravity()
    expect(empty.antigravity?.status).toBe('ok')
    expect(empty.antigravity?.weekly?.usedPercent).toBe(93)
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)

    // No recorder keeps today's behavior.
    fetchAntigravityRateLimits.mockClear()
    rateLimits.setAntigravityAccountUsageRecorder(null)
    const noRec = await rateLimits.refreshAntigravity()
    expect(noRec.antigravity?.status).toBe('ok')
    expect(noRec.antigravity?.weekly?.usedPercent).toBe(93)
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
  } finally {
    rateLimits.stop()
    readingsStore.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('never exceeds main call counts across 1 and 10 polls for unconfirmed host reads', async () => {
  const saved = [
    {
      accountId: 'acc-1',
      email: 'saved@example.test',
      active: false,
      selected: true,
      rateLimits: null
    }
  ]
  const keychainLogin = {
    kind: 'keychain' as const,
    fingerprint: 'fp-1',
    rewrites: 0,
    accountId: 'acc-1',
    email: 'saved@example.test'
  }
  const runPolls = async (
    recorder: Parameters<RateLimitService['setAntigravityAccountUsageRecorder']>[0],
    count: number
  ) => {
    fetchAntigravityRateLimits.mockReset().mockResolvedValue(antigravityOk(50))
    const service = new RateLimitService()
    service.setAntigravityAccountUsageRecorder(recorder)
    try {
      for (let i = 0; i < count; i++) {
        await service.refreshAntigravity()
      }
      return fetchAntigravityRateLimits.mock.calls.length
    } finally {
      service.stop()
    }
  }

  // Saved, null login: 0 / 0 (main: 1 / 10).
  const nullLoginRec = {
    readSnapshot: vi.fn().mockResolvedValue({ accounts: saved, login: null }),
    finish: vi.fn().mockResolvedValue(null),
    seedCachedUsage: vi.fn().mockResolvedValue([])
  }
  expect(await runPolls(nullLoginRec, 1)).toBe(0)
  expect(await runPolls(nullLoginRec, 10)).toBe(0)

  // Prompt skips finish: 1 / 10 (main: 1 / 10).
  const skippedFinishRec = {
    readSnapshot: vi.fn().mockResolvedValue({ accounts: saved, login: keychainLogin }),
    finish: vi.fn().mockResolvedValue(null),
    seedCachedUsage: vi.fn().mockResolvedValue([])
  }
  expect(await runPolls(skippedFinishRec, 1)).toBe(1)
  expect(await runPolls(skippedFinishRec, 10)).toBe(10)

  // Prompt skips finish with Refresh queued during first fetch: 2 / 20 (main: 2 / 20).
  const runQueuedRefresh = async (count: number) => {
    fetchAntigravityRateLimits.mockReset()
    const service = new RateLimitService()
    service.setAntigravityAccountUsageRecorder(skippedFinishRec)
    try {
      for (let i = 0; i < count; i++) {
        const first = Promise.withResolvers<ProviderRateLimits>()
        fetchAntigravityRateLimits
          .mockImplementationOnce(() => first.promise)
          .mockResolvedValueOnce(antigravityOk(50))
        const p1 = service.refreshAntigravity()
        await vi.waitFor(() => expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(i * 2 + 1))
        const p2 = service.refreshAntigravity()
        first.resolve(antigravityOk(50))
        await Promise.all([p1, p2])
      }
      return fetchAntigravityRateLimits.mock.calls.length
    } finally {
      service.stop()
    }
  }
  expect(await runQueuedRefresh(1)).toBe(2)
  expect(await runQueuedRefresh(10)).toBe(20)

  // Stable unknown Keychain, unconfirmed finish: 1 / 10 (main: 1 / 10).
  const unknownKeychainRec = {
    readSnapshot: vi.fn().mockResolvedValue({ accounts: saved, login: keychainLogin }),
    finish: vi.fn().mockResolvedValue({
      switched: true,
      unconfirmed: true,
      account: null,
      accounts: saved
    }),
    seedCachedUsage: vi.fn().mockResolvedValue([])
  }
  expect(await runPolls(unknownKeychainRec, 1)).toBe(1)
  expect(await runPolls(unknownKeychainRec, 10)).toBe(10)

  // Cold snapshot rejection: 0 / 0 (main: 1 / 10).
  const failedSnapRec = {
    readSnapshot: vi.fn().mockRejectedValue(new Error('denied')),
    finish: vi.fn().mockResolvedValue(null),
    seedCachedUsage: vi.fn().mockResolvedValue([])
  }
  expect(await runPolls(failedSnapRec, 1)).toBe(0)
  expect(await runPolls(failedSnapRec, 10)).toBe(0)
})

it('keeps automatic switching candidate selection unchanged from main after dropped unconfirmed readings', async () => {
  const hostTarget = { runtime: 'host' as const, wslDistro: null }
  const aliceCred = fakeCredential('alice@example.com', 'sub-alice', 'ref-alice')
  const bobCred = fakeCredential('bob@example.com', 'sub-bob', 'ref-bob')
  const carolCred = fakeCredential('carol@example.com', 'sub-carol', 'ref-carol')
  let activeFp = 'fp-bob-1'
  let activeCdat = '20261208133047Z'
  const bobExhausted = antigravityOk(100)
  const carolHealthy = antigravityOk(10)

  let vault: AntigravityAccountVault = {
    selectedAccountId: 'acc-alice',
    accounts: [
      {
        id: 'acc-alice',
        email: 'alice@example.com',
        subject: 'sub-alice',
        authMethod: 'oauth-personal',
        credentials: aliceCred,
        createdAt: START,
        updatedAt: START
      },
      {
        id: 'acc-bob',
        email: 'bob@example.com',
        subject: 'sub-bob',
        authMethod: 'oauth-personal',
        credentials: bobCred,
        createdAt: START,
        updatedAt: START,
        usage: [{ target: hostTarget, rateLimits: bobExhausted, source: 'active' }]
      },
      {
        id: 'acc-carol',
        email: 'carol@example.com',
        subject: 'sub-carol',
        authMethod: 'oauth-personal',
        credentials: carolCred,
        createdAt: START,
        updatedAt: START,
        usage: [{ target: hostTarget, rateLimits: carolHealthy, source: 'active' }]
      }
    ],
    verifiedLogin: {
      fingerprint: 'fp-bob-1',
      createdAt: activeCdat,
      email: 'bob@example.com',
      subject: 'sub-bob',
      authMethod: 'oauth-personal',
      accountId: 'acc-bob',
      expiryRead: true
    }
  }
  const store: AntigravityAccountStore = {
    read: async () => structuredClone(vault),
    write: async (next) => {
      vault = structuredClone(next)
    }
  }
  const backend: AntigravityCredentialBackend = {
    read: async () => parseAntigravityNativeCredential(bobCred),
    readWithoutPrompt: async () => ({
      fingerprint: activeFp,
      createdAt: activeCdat,
      settled: true,
      stableFrom: 0
    }),
    write: async () => {}
  }
  const accountService = new AntigravityAccountService(store, backend, () => Date.now())
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(accountService)
  )
  const pickBackup = () =>
    resolveAgySwitchCandidate(
      vault.accounts.filter((a) => a.id !== 'acc-alice').map((account) => ({ account })),
      undefined,
      'gemini',
      hostTarget,
      Date.now(),
      30 * 60_000
    )

  try {
    // Baseline (same as main): bob is exhausted (100%), so automatic switching picks carol.
    expect(pickBackup()).toMatchObject({ candidate: { accountId: 'acc-carol' } })

    // Drop an unconfirmed 5% reading (recreated Keychain item, new cdat): bob stays 100%, carol is still chosen.
    vi.mocked(fetchAntigravityRateLimits).mockImplementationOnce(async () => {
      activeFp = 'fp-unknown-new'
      activeCdat = '20261208190000Z'
      return antigravityOk(5)
    })
    await rateLimits.refreshAntigravity()
    expect(pickBackup()).toMatchObject({ candidate: { accountId: 'acc-carol' } })

    // When bob is healthy (20%), dropping an unconfirmed 100% reading keeps bob eligible (same as main).
    vault.accounts.find((a) => a.id === 'acc-bob')!.usage = [
      { target: hostTarget, rateLimits: antigravityOk(20), source: 'active' }
    ]
    expect(pickBackup()).toMatchObject({ candidate: { accountId: 'acc-bob' } })
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(100))
    await rateLimits.refreshAntigravity()
    expect(pickBackup()).toMatchObject({ candidate: { accountId: 'acc-bob' } })
  } finally {
    rateLimits.stop()
  }
})
