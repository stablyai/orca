import type * as FsPromises from 'node:fs/promises'
import {
  fakeCredential,
  createDirectHost,
  SAVED_ACCOUNT,
  START,
  withPlatform
} from './service-antigravity-accounts.test-fixture'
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
import * as usageFetcher from '../providers/antigravity/antigravity-usage-fetcher'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { runProcessSpecOnPosixWorkerStrict } from '../../git/command-runner/process-capture/strict-posix-worker-run'
import { RateLimitService } from './rate-limit-service'

const vaultStat = vi.hoisted(() =>
  vi.fn(async (): Promise<void> => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    stat: (...args: Parameters<typeof fs.stat>) =>
      args[0] === '/test/vault' ? vaultStat() : fs.stat(...args)
  }
})

vi.mock('../providers/antigravity/antigravity-inactive-account-usage', () => ({
  sweepStaleInactiveAntigravityHomes: async () => {}
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))

const realFetch = usageFetcher.fetchAntigravityRateLimits
const fetchAntigravityRateLimits = vi.fn<typeof realFetch>()
const HOST: RateLimitRuntimeTarget = { runtime: 'host', wslDistro: null }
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
  fetchAntigravityRateLimits.mockReset()
  vi.spyOn(usageFetcher, 'fetchAntigravityRateLimits').mockImplementation(
    fetchAntigravityRateLimits
  )
})

afterEach(() => {
  vaultStat.mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const directHost = createDirectHost(fetchAntigravityRateLimits)

it.each(['darwin', 'linux', 'win32'] as const)(
  'avoids all native reads without agy on %s',
  async (platform) => {
    const { rate, controls, events } = await directHost(platform)
    controls.available = false
    await rate.poll()
    expect((await rate.getState()).antigravity?.usageMetadata?.failureKind).toBe('cli-unavailable')
    await rate.refreshAntigravity()
    await rate.syncAntigravityAccountsSnapshot()
    expect(events).toEqual(['resolve', 'resolve'])
  }
)

it('preserves the saved selection and skips native login reads on EACCES', async () => {
  const { rate, recorder, selection, events } = await directHost()
  selection.note({ selectedAccountId: 'saved', accounts: [{ id: 'saved', email: alice }] })
  const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
  vaultStat.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
  await rate.refreshAntigravity()
  expect(selection.target()).toBe('saved')
  expect(events).toEqual(['resolve', 'presence', 'version', 'usage'])
  await expect(recorder.readSnapshot(HOST)).rejects.toBe(denied)
})

it('compares the login at completion even when the vault is gone', async () => {
  const { recorder, controls, saved, events } = await directHost()
  saved.push({ ...SAVED_ACCOUNT })
  vaultStat.mockResolvedValueOnce(undefined)
  const { login } = await recorder.readSnapshot(HOST)
  expect(login).toBeTruthy()
  events.length = 0
  const finish = (limits = antigravityOk(42), signal?: AbortSignal) =>
    recorder.finish(HOST, login!, limits, signal)
  const resolving = new AbortController()
  const pending = finish(undefined, resolving.signal)
  resolving.abort()
  expect(await pending).toBeNull()
  expect(events).toEqual([])
  const kept = { switched: false, account: { id: null, email: alice } }
  expect(await finish()).toMatchObject(kept)
  saved.length = 0
  expect(await finish()).toMatchObject(kept)
  controls.email = bob
  expect(await finish()).toMatchObject({ switched: true })
  controls.onEvent = (event) => {
    if (event === bob) {
      throw new Error('security timed out')
    }
  }
  // An unverified login keeps a quota-free hold but never quota.
  expect(await finish()).toMatchObject({ switched: true })
  expect(await finish({ ...antigravityOk(0), status: 'unavailable' })).toBeNull()
})

it('keeps the roster when the target stops resolving mid-fetch', async () => {
  const { recorder, saved } = await directHost()
  saved.push({ ...SAVED_ACCOUNT })
  vaultStat.mockResolvedValueOnce(undefined)
  const { login } = await recorder.readSnapshot(HOST)
  const wsl: RateLimitRuntimeTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
  await withPlatform('linux', async () => {
    expect(await recorder.finish(wsl, login!, antigravityOk(42))).toBeNull()
  })
})

it('decrypts the vault once per read around a saved-login poll', async () => {
  const { rate, saved, vaultReads } = await directHost()
  saved.push({ ...SAVED_ACCOUNT })
  vaultStat.mockResolvedValue(undefined)
  const before = vaultReads()
  await rate.refreshAntigravity()
  expect(vaultReads() - before).toBe(2)
})

it('keeps a sign-in hold when the last saved account is removed during the read', async () => {
  const { rate, controls, saved, events } = await directHost()
  saved.push({ ...SAVED_ACCOUNT })
  vaultStat.mockResolvedValue(undefined)
  controls.signInRequired = true
  controls.onEvent = (event) => {
    if (event === 'usage') {
      saved.length = 0
    }
  }
  const { antigravity } = await rate.refreshAntigravity()
  expect(antigravity?.usageMetadata).toMatchObject({
    failureKind: 'missing-credentials',
    retryAtMs: expect.any(Number),
    account: { id: null, email: alice }
  })
  expect(events.filter((event) => event === 'usage')).toHaveLength(1)
})

it('keeps a sign-in hold when the login cannot be read again after usage', async () => {
  const { rate, controls, events } = await directHost()
  controls.signInRequired = true
  controls.onEvent = (event) => {
    if (event === alice && events.includes('usage')) {
      throw new Error('security timed out')
    }
  }
  const { antigravity } = await rate.refreshAntigravity()
  expect(antigravity?.usageMetadata).toMatchObject({
    failureKind: 'missing-credentials',
    retryAtMs: expect.any(Number)
  })
  expect(events.filter((event) => event === 'usage')).toHaveLength(1)
})

it('lets a joined WSL target read reuse the one re-read after a vault error at completion', async () => {
  const { rate, controls, saved } = await directHost('win32')
  await withPlatform('win32', async () => {
    const ubuntu: RateLimitRuntimeTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    rate.setAntigravityFetchTarget(ubuntu)
    await rate.syncAntigravityAccountsSnapshot()
    Object.assign(controls, { running: true, guestAgy: true })
    saved.push({ ...SAVED_ACCOUNT })
    let usages = 0
    controls.onEvent = (event) => {
      if (event === 'usage') {
        controls.signInRequired = usages++ > 0
      }
    }
    vaultStat
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
    const { reading } = await rate.readAntigravityUsageForTarget(ubuntu, true)
    expect(reading?.usageMetadata?.failureKind).toBe('missing-credentials')
    expect(usages).toBe(2)
  })
})

it('re-reads a switched login once, then leaves it to the next poll', async () => {
  const { rate, controls, events } = await directHost()
  let switches = 0
  controls.onEvent = (event) => {
    if (event === 'usage' && switches++ < 3) {
      controls.email = controls.email === alice ? bob : alice
    }
  }
  await rate.refreshAntigravity()
  expect(events.filter((event) => event === 'usage')).toHaveLength(2)
})

it.each([false, true])('treats a vault without saved accounts as missing, agy=%s', async (agy) => {
  const { rate, recorder, controls, events } = await directHost()
  controls.available = agy
  vaultStat.mockResolvedValue(undefined)
  const { antigravity } = await rate.refreshAntigravity()
  expect(antigravity?.usageMetadata?.account?.email).toBe(agy ? alice : undefined)
  expect(await recorder.readInactiveCandidates!(HOST)).toMatchObject({ accounts: [] })
  expect(events).toEqual(['service', ...(agy ? cold : ['resolve']), 'service'])
})

it.each([false, true])(
  'avoids host discovery and credentials for a guest, running=%s',
  async (running) => {
    const { rate, controls, events } = await directHost('win32')
    controls.running = running
    rate.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    const state = await rate.refreshAntigravity()
    expect(state.antigravity?.usageMetadata?.failureKind).toBe('cli-unavailable')
    expect(events).toEqual(running ? ['guest-file', 'guest-version'] : [])
  }
)

const alice = 'alice@example.test'
const bob = 'bob@example.test'
const cold = ['resolve', 'presence', 'version', 'service', alice, 'usage', alice]
it('brackets cold and warm direct usage and retries only the switched reading', async () => {
  const { rate, controls, events, write } = await directHost()
  const first = await rate.refreshAntigravity()
  expect(first.antigravity).toMatchObject({
    status: 'ok',
    usageMetadata: { account: { id: null, email: alice } }
  })
  expect(events).toEqual(cold)
  events.length = 0
  controls.onEvent = (event) => {
    if (event === 'usage') {
      controls.email = bob
    }
  }
  const switched = await rate.refreshAntigravity()
  expect(switched.antigravity?.usageMetadata?.account).toEqual({ id: null, email: bob })
  expect(events).toEqual([
    'resolve',
    'presence',
    'service',
    alice,
    'usage',
    bob,
    'resolve',
    'presence',
    'service',
    bob,
    'usage',
    bob
  ])
  expect(write).not.toHaveBeenCalled()
})

it.each(['version', 'sample', 'superseded', 'finish'])(
  'stops after cancellation or loss of ownership at %s',
  async (stage) => {
    const { rate, controls, events } = await directHost()
    const controller = new AbortController()
    const last = stage === 'version' ? 3 : stage === 'finish' ? 7 : 5
    controls.onEvent = () => {
      if (events.length === last) {
        if (stage === 'superseded') {
          rate.supersede()
        } else {
          controller.abort()
        }
      }
    }
    await rate.poll(controller.signal)
    expect(events).toEqual(cold.slice(0, last))
    expect((await rate.getState()).antigravity?.status).toBe('fetching')
  }
)

it.each(['service', 'usage'])(
  'keeps live usage and identity failures separate at %s',
  async (failure) => {
    const { rate, controls, events } = await directHost()
    controls.onEvent = (event) => {
      if (event === failure) {
        throw new Error('failed')
      }
    }
    const { antigravity } = await rate.refreshAntigravity()
    if (failure === 'service') {
      expect(antigravity?.status).toBe('ok')
      expect(antigravity?.usageMetadata?.account).toBeUndefined()
      expect(events).toEqual([...cold.slice(0, 4), 'usage'])
    } else {
      expect(antigravity?.status).toBe('error')
      expect(events).toEqual(cold)
    }
  }
)

it.each(['absent', 'locked', 'unsupported', 'latched'] as const)(
  'skips direct login when %s',
  async (reason) => {
    const { rate, controls, events } = await directHost()
    if (reason === 'latched') {
      usageFetcher.markAntigravityUsageRuntimeUnsupported('host')
    } else if (reason === 'unsupported') {
      controls.version = '1.0.0'
    } else {
      controls.presence = reason
    }
    await rate.refreshAntigravity()
    expect(events).toEqual(
      reason === 'latched' ? [] : reason === 'unsupported' ? cold.slice(0, 3) : cold.slice(0, 2)
    )
  }
)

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
