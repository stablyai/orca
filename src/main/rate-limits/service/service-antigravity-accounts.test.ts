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
import * as accountHost from '../../antigravity/native-account-host'
import {
  createAntigravityAccountUsageRecorder,
  createAntigravityAccountUsageRecorderForService
} from '../providers/antigravity/antigravity-account-usage'
import { runProcessSpecOnPosixWorkerStrict } from '../../git/command-runner/process-capture/strict-posix-worker-run'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/antigravity/antigravity-inactive-account-usage', () => ({
  sweepStaleInactiveAntigravityHomes: async () => {}
}))
vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))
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

it('attributes raw CLI quota to the direct host login without a saved account vault', async () => {
  const login = parseAntigravityNativeCredential(
    JSON.stringify({
      auth_method: 'oauth-personal',
      id_token_email: 'direct@example.com',
      token: { access_token: 'synthetic' }
    })
  )
  const service = new AntigravityAccountService(
    {
      read: async () => ({ selectedAccountId: null, accounts: [] }),
      write: async () => {
        throw new Error('unexpected vault write')
      }
    },
    {
      read: async () => login,
      write: async () => {
        throw new Error('unexpected login change')
      }
    }
  )
  const path = vi
    .spyOn(accountHost, 'getAntigravityAccountVaultPath')
    .mockReturnValue('/missing/vault')
  const host = vi.spyOn(accountHost, 'getAntigravityAccountService').mockResolvedValue(service)
  const rateLimits = new RateLimitService()
  try {
    rateLimits.setAntigravityAccountUsageRecorder(createAntigravityAccountUsageRecorder())
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(43))
    const state = await rateLimits.refreshAntigravity()
    expect(state.antigravity).toMatchObject({
      status: 'ok',
      weekly: { usedPercent: 43 },
      usageMetadata: { account: { id: null, email: 'direct@example.com' } }
    })
  } finally {
    rateLimits.stop()
    host.mockRestore()
    path.mockRestore()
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
    const publishedStatuses: (string | null)[] = []
    const unsubscribe = rateLimits.onStateChange((state) => {
      publishedStatuses.push(state.rateLimits.antigravity?.status ?? null)
    })
    const followUp = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce(async () => {
        // Simulate an external `agy` login change happening while `agy -p /usage` is running.
        publishedStatuses.length = 0
        activeContents = bobCred
        return antigravityOk(95)
      })
      .mockImplementationOnce(() => followUp.promise)
    const pendingRefresh = rateLimits.refreshAntigravity()
    await vi.waitFor(() => {
      expect(vi.mocked(fetchAntigravityRateLimits)).toHaveBeenCalledTimes(2)
    })
    // Between dropping the stale reading and the follow-up landing, Antigravity stays fetching rather than null.
    const midSwitch = await rateLimits.getState()
    expect(midSwitch.antigravity?.status).toBe('fetching')
    expect(midSwitch.antigravity?.weekly).toBeNull()
    expect(publishedStatuses).not.toContain(null)
    followUp.resolve(antigravityOk(33))
    const state = await pendingRefresh
    unsubscribe()
    expect(publishedStatuses).not.toContain(null)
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
        rewrites: 0,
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

it('skips rewriting the Antigravity vault when seeding an identical or older usage reading', async () => {
  const aliceCred = fakeCredential('alice@example.com', 'sub-alice', 'ref-alice')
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
      }
    ]
  }
  const writeSpy = vi.fn(async (next: AntigravityAccountVault) => {
    vault = structuredClone(next)
  })
  const store: AntigravityAccountStore = {
    read: async () => structuredClone(vault),
    write: writeSpy
  }
  const backend: AntigravityCredentialBackend = {
    read: async () => parseAntigravityNativeCredential(aliceCred),
    write: async () => {}
  }
  const accountService = new AntigravityAccountService(store, backend, () => Date.now())
  const recorder = recorderFor(accountService)

  const initial = { ...antigravityOk(40), updatedAt: START + 10_000 }
  await recorder.seedCachedUsage(HOST, 'acc-alice', initial)
  expect(writeSpy).toHaveBeenCalledTimes(1)

  // Identical and older readings must not rewrite the vault.
  await recorder.seedCachedUsage(HOST, 'acc-alice', initial)
  await recorder.seedCachedUsage(HOST, 'acc-alice', {
    ...antigravityOk(30),
    updatedAt: START + 5_000
  })
  expect(writeSpy).toHaveBeenCalledTimes(1)

  // A newer reading writes once.
  await recorder.seedCachedUsage(HOST, 'acc-alice', {
    ...antigravityOk(55),
    updatedAt: START + 20_000
  })
  expect(writeSpy).toHaveBeenCalledTimes(2)
})

it('preserves missing-credentials provenance on the fetching snapshot across account-change refresh', async () => {
  const rateLimits = new RateLimitService()
  try {
    const signedOut: ProviderRateLimits = {
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: 1,
      error: 'Sign in with agy',
      status: 'unavailable',
      usageMetadata: { failureKind: 'missing-credentials' }
    }
    const followUp = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchAntigravityRateLimits)
      .mockResolvedValueOnce(signedOut)
      .mockImplementationOnce(() => followUp.promise)
    await rateLimits.refreshAntigravity()

    const switchRefresh = rateLimits.refreshForAntigravityAccountChange(undefined, {
      awaitFetch: true
    })
    const midSwitch = await rateLimits.getState()
    expect(midSwitch.antigravity?.status).toBe('fetching')
    expect(midSwitch.antigravity?.usageMetadata?.failureKind).toBe('missing-credentials')
    followUp.resolve(signedOut)
    await switchRefresh
  } finally {
    rateLimits.stop()
  }
})

it('discards a switched reading and retries the new login on the usage-menu worker', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const aliceCred = fakeCredential('alice@example.com', 'sub-alice', 'ref-alice')
  const bobCred = fakeCredential('bob@example.com', 'sub-bob', 'ref-bob')
  let activeFp = 'fp-alice'
  let vault: AntigravityAccountVault = {
    selectedAccountId: 'acc-alice',
    accounts: [
      {
        id: 'acc-alice',
        email: 'alice@example.com',
        subject: 'sub-alice',
        authMethod: 'oauth-personal',
        createdAt: 1,
        updatedAt: 1,
        credentials: aliceCred
      },
      {
        id: 'acc-bob',
        email: 'bob@example.com',
        subject: 'sub-bob',
        authMethod: 'oauth-personal',
        createdAt: 2,
        updatedAt: 2,
        credentials: bobCred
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
  const backend: AntigravityCredentialBackend = {
    read: async () =>
      parseAntigravityNativeCredential(activeFp === 'fp-alice' ? aliceCred : bobCred),
    readWithoutPrompt: async () => ({ fingerprint: activeFp, stableFrom: 0, settled: true }),
    write: async () => {}
  }
  const accountService = new AntigravityAccountService(store, backend, () => Date.now())
  const rateLimits = new RateLimitService()
  try {
    rateLimits.setAntigravityAccountUsageRecorder(recorderFor(accountService))
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(25))
    await rateLimits.refreshAntigravity()
    expect(vi.mocked(fetchAntigravityRateLimits).mock.calls[0]?.[0]?.runCommand).toBeUndefined()

    // External login change to bob detected via usage-menu sync: clears outgoing bars, injects strict worker + cached env, and preserves origin on mid-fetch switch retry.
    activeFp = 'fp-bob'
    vault.verifiedLogin = {
      fingerprint: 'fp-bob',
      email: 'bob@example.com',
      subject: 'sub-bob',
      authMethod: 'oauth-personal',
      accountId: 'acc-bob',
      expiryRead: true
    }
    const firstMenuFetch = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce(() => firstMenuFetch.promise)
      .mockResolvedValueOnce(antigravityOk(70))

    await rateLimits.syncAntigravityAccountsSnapshot(HOST, {
      refreshIfActiveChanged: true,
      origin: 'usage-menu'
    })
    await vi.waitFor(() => expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2))
    const menuFetchOpts = vi.mocked(fetchAntigravityRateLimits).mock.calls[1]?.[0]
    expect(menuFetchOpts?.runCommand).toBe(runProcessSpecOnPosixWorkerStrict)
    expect(menuFetchOpts?.resolveEnvironment).toBeTypeOf('function')
    // Outgoing alice bars cleared synchronously while bob fetch is pending.
    expect((await rateLimits.getState()).antigravity?.status).toBe('fetching')

    // Switch back mid-fetch: retry preserves usage-menu origin and drops stale reading.
    activeFp = 'fp-alice'
    vault.verifiedLogin = {
      fingerprint: 'fp-alice',
      email: 'alice@example.com',
      subject: 'sub-alice',
      authMethod: 'oauth-personal',
      accountId: 'acc-alice',
      expiryRead: true
    }
    firstMenuFetch.resolve(antigravityOk(99))
    await vi.waitFor(() => expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(3))
    expect(vi.mocked(fetchAntigravityRateLimits).mock.calls[2]?.[0]?.runCommand).toBe(
      runProcessSpecOnPosixWorkerStrict
    )
    await vi.waitFor(async () =>
      expect((await rateLimits.getState()).antigravity?.usageMetadata?.account?.id).toBe(
        'acc-alice'
      )
    )
    expect((await rateLimits.getState()).antigravity?.weekly?.usedPercent).toBe(70)
  } finally {
    rateLimits.stop()
    vi.restoreAllMocks()
  }
})
