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

    // 2. Mid-fetch new Keychain item (new cdat): drops 100%, retries once, settles unconfirmed, never writes default or acc-alice.
    fetchAntigravityRateLimits.mockClear()
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce(async () => {
        activeFp = 'fp-new-cdat'
        activeCdat = '20261208160000Z'
        return antigravityOk(100)
      })
      .mockResolvedValueOnce(antigravityOk(100))
    const recreated = await rateLimits.refreshAntigravity()
    expect(recreated.antigravity?.status).toBe('error')
    expect(recreated.antigravity?.weekly).toBeNull()
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2)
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

    // 4. Bug 3: concurrent prompting > 0 skips finish() on host -> drops 88%, retries once, settles unconfirmed, never writes default.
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
    vi.mocked(fetchAntigravityRateLimits)
      .mockResolvedValueOnce(antigravityOk(88))
      .mockResolvedValueOnce(antigravityOk(88))
    const skipped = await rateLimits.refreshAntigravity()
    expect(skipped.antigravity?.status).toBe('error')
    expect(skipped.antigravity?.weekly).toBeNull()
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2)
    expect(await hasDefaultSeries()).toBe(false)
    holdPrompt.resolve()
    holdPrompt = null
    await promptingRead

    // 5. Bug 3: login === null with saved accounts on host -> settles unconfirmed, never writes default.
    quietMode = 'null'
    fetchAntigravityRateLimits.mockClear()
    vi.mocked(fetchAntigravityRateLimits)
      .mockResolvedValueOnce(antigravityOk(77))
      .mockResolvedValueOnce(antigravityOk(77))
    const noLogin = await rateLimits.refreshAntigravity()
    expect(noLogin.antigravity?.status).toBe('error')
    expect(noLogin.antigravity?.weekly).toBeNull()
    expect(await hasDefaultSeries()).toBe(false)
  } finally {
    holdPrompt?.resolve()
    rateLimits.stop()
    readingsStore.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
