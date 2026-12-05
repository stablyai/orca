import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault
} from '../../antigravity/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/native-credential-codec'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { RateLimitService } from './rate-limit-service'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import { credential, harness } from '../../antigravity/native-account-test-fixtures'
import {
  checkHostAntigravityUsageCredentials,
  antigravityUsageUnavailable
} from '../providers/antigravity/antigravity-usage-credential-gate'
import { STALE_THRESHOLD_MS } from './service-types'
import { parseAntigravityUsageEnvelope } from '../providers/antigravity/antigravity-usage-response'

vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))
vi.mock('../providers/antigravity/antigravity-usage-credential-gate', async (original) => ({
  ...(await original<object>()),
  checkHostAntigravityUsageCredentials: vi.fn(async () => null)
}))
vi.mock('../../antigravity/agy-launch-credential-authority', async (original) => ({
  ...(await original<object>()),
  agySharesHostCredentialInputs: () => true
}))
vi.mock(
  '../../runtime/agent-session/environment/structured-agent-shell-environment',
  async (original) => ({
    ...(await original<object>()),
    hostShellEnvironment: async () => ({ HOME: '/home/qa' })
  })
)
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))

const HOST: RateLimitRuntimeTarget = { runtime: 'host', wslDistro: null }
const START = Date.parse('2026-12-01T12:00:00Z')

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

function fakeCredential(email: string, sub: string, refreshToken: string): string {
  return JSON.stringify({
    authMethod: 'oauth-personal',
    token: {
      access_token: `access-${sub}`,
      refresh_token: refreshToken,
      id_token: fakeJwt({ email, sub }),
      expiry_date: START + 3_600_000
    }
  })
}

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

const recorderFor = createAntigravityAccountUsageRecorderForService

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  vi.mocked(fetchAntigravityRateLimits).mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

it('offers only fresh included quota bound to the cut, vault, native login and target', async () => {
  let experiment = true
  const h = harness(credential('alpha', 1), { accountSwitchingEnabled: () => experiment })
  const alpha = (await h.service.addCurrentAccount()).activeAccountId!
  h.setNative(credential('bravo', 2))
  const bravo = (await h.service.addCurrentAccount()).activeAccountId!
  const rateLimits = new RateLimitService()
  rateLimits.setAccountSwitchingEnabled(() => experiment)
  rateLimits.setAntigravityAccountUsageRecorder(recorderFor(h.service))
  const resetsAt = START + 86_400_000
  const observe = async (remainingFraction: number) => {
    const quota = parseAntigravityUsageEnvelope(
      {
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini models',
                buckets: [
                  {
                    id: 'gemini-weekly',
                    window: 'weekly',
                    remaining_fraction: remainingFraction,
                    disabled: false,
                    reset_time: new Date(resetsAt).toISOString()
                  }
                ]
              }
            ]
          }
        }
      },
      true
    )!
    const reading = antigravityOk(quota.weekly!.usedPercent)
    reading.usageMetadata = {
      ...reading.usageMetadata,
      antigravityQuota: quota.quota
    }
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(reading)
    await rateLimits.refreshAntigravity()
  }
  const target = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'workspace-id',
    workspaceKind: 'folder'
  } as const
  const launchedAccount = {
    accountHome: antigravityHostAccountHome('/home/qa'),
    accountId: alpha,
    fence: 4
  }
  const cut = { fence: 4, chain: 0, turnEndedAt: START, turnItemId: 'quota' }
  const input = {
    hostId: 'local',
    record: { provider: 'antigravity' as const, location: target, launchedAccount },
    cut,
    launch: { fence: 4, modelId: 'gemini-3.5-flash', environment: { HOME: '/home/qa' } }
  }
  try {
    await observe(0.4)
    await h.service.selectAccount(alpha)
    await observe(0.004)
    expect((await rateLimits.getState()).antigravity?.weekly?.usedPercent).toBe(100)
    expect(await rateLimits.readAntigravityQuotaEvidence(input)).toBeNull()
    await observe(0)
    expect(await rateLimits.readAntigravityQuotaEvidence(input)).toMatchObject({
      accountId: alpha,
      spentUntil: resetsAt,
      candidates: [{ accountId: bravo }]
    })
    const before = (await h.service.listAccounts()).accounts.map(({ id }) => id)
    await h.service.reorderAccounts(before.toReversed())
    expect((await h.service.listAccounts()).accounts.map(({ id }) => id)).toEqual(
      before.toReversed()
    )
    experiment = false
    expect(await rateLimits.readAntigravityQuotaEvidence(input)).toBeNull()
    await expect(h.service.reorderAccounts(before)).rejects.toThrow('experiment is disabled')
    expect((await h.service.listAccounts()).accounts.map(({ id }) => id)).toEqual(before)
    experiment = true
    expect(
      await rateLimits.readAntigravityQuotaEvidence({
        ...input,
        launch: { ...input.launch, environment: { HOME: '/home/qa', AGY_ADC_AUTH: '1' } }
      })
    ).toBeNull()
    expect(
      await rateLimits.readAntigravityQuotaEvidence({ ...input, cut: { ...cut, fence: 3 } })
    ).toBeNull()
    expect(
      await rateLimits.readAntigravityQuotaEvidence({ ...input, hostId: 'another-host' })
    ).toBeNull()
    expect(
      await rateLimits.readAntigravityQuotaEvidence({
        ...input,
        record: { ...input.record, location: { ...target, wslDistro: 'Ubuntu' } }
      })
    ).toBeNull()
    h.setNative(credential('bravo', 2))
    expect(await rateLimits.readAntigravityQuotaEvidence(input)).toBeNull()
    h.setNative(credential('alpha', 1))

    vi.mocked(checkHostAntigravityUsageCredentials).mockResolvedValueOnce(
      antigravityUsageUnavailable('locked', 'keychain-unavailable', START)
    )
    expect(await rateLimits.readAntigravityQuotaEvidence(input)).toBeNull()
    vi.setSystemTime(START + STALE_THRESHOLD_MS + 1)
    await observe(0)
    const freshCut = { ...input, cut: { ...cut, turnEndedAt: Date.now() } }
    expect(await rateLimits.readAntigravityQuotaEvidence(freshCut)).toMatchObject({
      candidates: []
    })
    rateLimits.setProviderUsagePolicyResolver(() => 'disabled')
    expect(await rateLimits.readAntigravityQuotaEvidence(freshCut)).toBeNull()
  } finally {
    rateLimits.stop()
  }
})

it('attributes and caches Antigravity usage without prompting macOS Keychain, and isolates switches', async () => {
  const aliceCred = fakeCredential('alice@example.com', 'sub-alice', 'ref-alice')
  const bobCred = fakeCredential('bob@example.com', 'sub-bob', 'ref-bob')
  let activeFingerprint = 'fp-alice'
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
      fingerprint: 'fp-alice',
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
  const readSpy = vi.fn(async () => parseAntigravityNativeCredential(activeContents))
  const backend: AntigravityCredentialBackend = {
    read: readSpy,
    readWithoutPrompt: async () => ({
      fingerprint: activeFingerprint,
      settled: true,
      stableFrom: START - 5_000
    }),
    write: async (contents) => {
      activeContents = contents
      activeFingerprint = contents === bobCred ? 'fp-bob' : 'fp-alice'
    }
  }

  const accountService = new AntigravityAccountService(store, backend, () => Date.now())
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(recorderFor(accountService))

  try {
    // Reading Alice's usage must never invoke backend.read() (which prompts Keychain on macOS).
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(82))
    const aliceState = await rateLimits.refreshAntigravity()
    expect(readSpy).not.toHaveBeenCalled()
    expect(aliceState.antigravity?.weekly?.usedPercent).toBe(82)
    expect(aliceState.antigravity?.usageMetadata?.account).toEqual({
      id: 'acc-alice',
      email: 'alice@example.com'
    })
    expect(aliceState.antigravity?.usageMetadata?.authProvenance).toBe('host:account:acc-alice')
    expect(aliceState.antigravityAccounts).toEqual([
      expect.objectContaining({
        accountId: 'acc-alice',
        email: 'alice@example.com',
        active: true,
        rateLimits: expect.objectContaining({
          weekly: expect.objectContaining({ usedPercent: 82 })
        })
      }),
      expect.objectContaining({
        accountId: 'acc-bob',
        email: 'bob@example.com',
        active: false,
        rateLimits: null
      })
    ])

    // Explicit user switch to Bob updates the native login, seeds Alice's cache, and fetches Bob.
    await accountService.selectAccount('acc-bob')
    readSpy.mockClear()

    // Even if Bob's usage fetch fails, Alice's 82% bars must NOT bleed onto Bob via stale policy.
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce({
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'Network timeout',
      status: 'error',
      usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance: 'host' }
    })
    const bobErrorState = await rateLimits.refreshForAntigravityAccountChange(HOST, {
      outgoingAccountId: 'acc-alice',
      awaitFetch: true
    })
    expect(readSpy).not.toHaveBeenCalled()
    expect(bobErrorState.antigravity?.status).toBe('error')
    expect(bobErrorState.antigravity?.weekly).toBeNull()
    expect(
      bobErrorState.antigravityAccounts?.find((a) => a.accountId === 'acc-alice')
    ).toMatchObject({
      active: false,
      rateLimits: expect.objectContaining({ weekly: expect.objectContaining({ usedPercent: 82 }) })
    })
    expect(bobErrorState.antigravityAccounts?.find((a) => a.accountId === 'acc-bob')).toMatchObject(
      {
        active: true,
        selected: true,
        rateLimits: null
      }
    )

    // Once Bob's fetch succeeds, both Alice (cached) and Bob (live + cached) carry their own usage.
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(15))
    const bobOkState = await rateLimits.refreshAntigravity()
    expect(readSpy).not.toHaveBeenCalled()
    expect(bobOkState.antigravity?.weekly?.usedPercent).toBe(15)
    expect(bobOkState.antigravity?.usageMetadata?.account).toEqual({
      id: 'acc-bob',
      email: 'bob@example.com'
    })
    expect(
      bobOkState.antigravityAccounts?.find((a) => a.accountId === 'acc-alice')?.rateLimits?.weekly
        ?.usedPercent
    ).toBe(82)
    expect(
      bobOkState.antigravityAccounts?.find((a) => a.accountId === 'acc-bob')?.rateLimits?.weekly
        ?.usedPercent
    ).toBe(15)
  } finally {
    rateLimits.stop()
  }
})

it('drops an Antigravity reading when the native login switches to another account mid-fetch', async () => {
  const aliceCred = fakeCredential('alice@example.com', 'sub-alice', 'ref-alice')
  const bobCred = fakeCredential('bob@example.com', 'sub-bob', 'ref-bob')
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
    ]
  }
  const store: AntigravityAccountStore = {
    read: async () => structuredClone(vault),
    write: async (next) => {
      vault = structuredClone(next)
    }
  }
  const backend: AntigravityCredentialBackend = {
    read: async () => parseAntigravityNativeCredential(activeContents),
    write: async (contents) => {
      activeContents = contents
    }
  }

  const accountService = new AntigravityAccountService(store, backend, () => Date.now())
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(recorderFor(accountService))

  try {
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce(async () => {
        // Simulate an external `agy` login change happening while `agy -p /usage` is running.
        activeContents = bobCred
        return antigravityOk(95)
      })
      .mockResolvedValueOnce(antigravityOk(33))
    const state = await rateLimits.refreshAntigravity()
    // The stale 95% reading is dropped, Alice stays uncached, and the queued follow-up reads Bob's 33%.
    expect(state.antigravity?.weekly?.usedPercent).toBe(33)
    expect(state.antigravity?.usageMetadata?.account).toEqual({
      id: 'acc-bob',
      email: 'bob@example.com'
    })
    expect(
      state.antigravityAccounts?.find((account) => account.accountId === 'acc-alice')?.rateLimits
    ).toBeNull()
    expect(
      state.antigravityAccounts?.find((account) => account.accountId === 'acc-bob')?.rateLimits
        ?.weekly?.usedPercent
    ).toBe(33)
  } finally {
    rateLimits.stop()
  }
})

it('clears live bars synchronously before cache I/O and never seeds an unattributed reading onto the outgoing account', async () => {
  const seedGate = Promise.withResolvers<void>()
  const seedSpy = vi.fn(async () => {
    await seedGate.promise
    return []
  })
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder({
    readSnapshot: async () => ({ accounts: [], login: null }),
    finish: async () => ({ switched: false, account: null, accounts: [] }),
    seedCachedUsage: seedSpy
  })

  try {
    // Unattributed live reading (e.g. unsaved native login) must never overwrite an outgoing account's cache.
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(91))
    await rateLimits.refreshAntigravity()
    expect((await rateLimits.getState()).antigravity?.weekly?.usedPercent).toBe(91)

    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(20))
    const pendingRefresh = rateLimits.refreshForAntigravityAccountChange(HOST, {
      outgoingAccountId: 'acc-alice',
      awaitFetch: true
    })
    // Active bars are cleared immediately before any async cache/snapshot I/O settles.
    expect((await rateLimits.getState()).antigravity?.status).toBe('fetching')
    expect((await rateLimits.getState()).antigravity?.weekly).toBeNull()
    seedGate.resolve()
    await pendingRefresh
    expect(seedSpy).not.toHaveBeenCalled()
    expect((await rateLimits.getState()).antigravity?.weekly?.usedPercent).toBe(20)
  } finally {
    seedGate.resolve()
    rateLimits.stop()
  }
})

it('does not fall back to seeding a B-stamped reading when outgoingAccountId is explicitly null', async () => {
  const seedSpy = vi.fn(async () => [])
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder({
    readSnapshot: async () => ({
      accounts: [],
      login: {
        kind: 'keychain',
        fingerprint: 'fp-bob',
        accountId: 'acc-bob',
        email: 'bob@example.com'
      }
    }),
    finish: async () => ({
      switched: false,
      account: { id: 'acc-bob', email: 'bob@example.com' },
      accounts: []
    }),
    seedCachedUsage: seedSpy
  })
  try {
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(40))
    await rateLimits.refreshAntigravity()
    expect((await rateLimits.getState()).antigravity?.usageMetadata?.account?.id).toBe('acc-bob')

    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(12))
    await rateLimits.refreshForAntigravityAccountChange(HOST, {
      outgoingAccountId: null,
      awaitFetch: true
    })
    expect(seedSpy).not.toHaveBeenCalled()
    expect((await rateLimits.getState()).antigravity?.weekly?.usedPercent).toBe(12)
  } finally {
    rateLimits.stop()
  }
})
