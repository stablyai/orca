import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../../antigravity/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/native-credential-codec'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { fetchInactiveAntigravityAccountUsage } from '../providers/antigravity/antigravity-inactive-account-usage'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import {
  prepareHostAntigravityRunner,
  type AntigravityVersionCheck
} from '../providers/antigravity/antigravity-usage-host-program'
import { RateLimitService } from './rate-limit-service'
import { INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS } from './service-inactive-antigravity'
import { publishedInactiveAntigravityReads } from './inactive-antigravity-read-status'
import { INACTIVE_FETCH_DEBOUNCE_MS, MIN_REFETCH_MS } from './service-types'

vi.mock('../providers/antigravity/antigravity-usage-fetcher', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchAntigravityRateLimits: vi.fn()
}))
vi.mock('../providers/antigravity/antigravity-usage-host-program', () => ({
  prepareHostAntigravityRunner: vi.fn()
}))
vi.mock('../providers/antigravity/antigravity-inactive-account-usage', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchInactiveAntigravityAccountUsage: vi.fn(),
  sweepStaleInactiveAntigravityHomes: vi.fn(async () => {})
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))

const START = Date.parse('2026-12-08T12:00:00Z')

function fakeCred(id: string, refreshToken = `ref-${id}`, accessToken = `access-${id}`): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const claims = {
    email: `${id}@example.com`,
    sub: `sub-${id}`,
    iss: 'https://accounts.google.com',
    email_verified: true
  }
  return JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: accessToken,
      refresh_token: refreshToken,
      id_token: `${b64({ alg: 'none' })}.${b64(claims)}.sig`,
      expiry: '2026-12-08T13:00:00Z'
    }
  })
}

const makeAccount = (id: string, credentials = fakeCred(id)): StoredAntigravityAccount => ({
  id,
  authMethod: 'consumer',
  subject: `sub-${id}`,
  email: `${id}@example.com`,
  credentials,
  createdAt: START,
  updatedAt: START
})

function antigravityOk(usedPercent: number, updatedAt = Date.now()): ProviderRateLimits {
  const window = {
    usedPercent,
    windowMinutes: 10_080,
    resetsAt: START + 86_400_000,
    resetDescription: null
  }
  return {
    provider: 'antigravity',
    session: null,
    weekly: window,
    buckets: [{ name: 'Gemini models', group: 'Gemini models', ...window }],
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance: 'host' }
  }
}

const okRead = (usedPercent: number, refreshedCredentials: string | null = null) => ({
  kind: 'ok' as const,
  limits: antigravityOk(usedPercent),
  refreshedCredentials
})

function createHarness(accounts: StoredAntigravityAccount[], activeCredential: string | null) {
  let vault: AntigravityAccountVault = {
    selectedAccountId: 'active',
    accounts: structuredClone(accounts)
  }
  let current = activeCredential
  let writeCount = 0
  const store: AntigravityAccountStore = {
    read: async () => structuredClone(vault),
    write: async (next) => {
      writeCount += 1
      vault = structuredClone(next)
    }
  }
  const backend: AntigravityCredentialBackend = {
    read: async () => (current ? parseAntigravityNativeCredential(current) : null),
    readWithoutPrompt: async () => ({
      credential: current ? parseAntigravityNativeCredential(current) : null
    }),
    write: async (contents) => {
      current = contents
    }
  }
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(
      new AntigravityAccountService(store, backend, () => Date.now())
    )
  )
  return {
    rateLimits,
    getVault: () => vault,
    getWriteCount: () => writeCount,
    setActiveCredential: (n: string | null) => {
      current = n
    }
  }
}

async function readStatuses(rateLimits: RateLimitService) {
  return (await rateLimits.getStateForAccountStream()).rateLimits.inactiveAntigravityReads
}

const dummyRunner = {
  homePath: '/tmp/fake-home',
  env: {},
  platform: 'linux' as const,
  run: vi.fn(),
  verifyVersion: vi.fn(async (): Promise<AntigravityVersionCheck> => ({
    supported: true,
    version: '1.5.26'
  }))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  vi.mocked(fetchAntigravityRateLimits).mockReset()
  vi.mocked(prepareHostAntigravityRunner).mockReset()
  vi.mocked(prepareHostAntigravityRunner).mockResolvedValue(dummyRunner)
  vi.mocked(fetchInactiveAntigravityAccountUsage).mockReset()
  dummyRunner.verifyVersion.mockResolvedValue({ supported: true, version: '1.5.26' })
})

afterEach(() => {
  vi.useRealTimers()
})

describe.skipIf(process.platform === 'win32' || process.platform === 'darwin')(
  'RateLimitService.fetchInactiveAntigravityAccountsOnOpen',
  () => {
    it('obeys R7/R8: skips active and tracked accounts, runs sequentially, enforces 5 min floor, force bypasses floor', async () => {
      const active = makeAccount('active')
      const harness = createHarness(
        [active, makeAccount('bob'), makeAccount('carol'), makeAccount('tracked')],
        active.credentials
      )
      const releaseTracked = AGY_HOST_SELECTION.track('tracked')
      let inFlight = 0
      let maxConcurrent = 0
      const order: string[] = []
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async (account) => {
        inFlight += 1
        maxConcurrent = Math.max(maxConcurrent, inFlight)
        order.push(account.id)
        await Promise.resolve()
        inFlight -= 1
        return okRead(account.id === 'bob' ? 25 : 40)
      })

      try {
        const firstPass = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
        await vi.waitFor(() => expect(order).toEqual(['bob']))
        // Staggered by 1.5 s before probing the next account.
        await vi.advanceTimersByTimeAsync(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS - 100)
        expect(order).toEqual(['bob'])
        await vi.advanceTimersByTimeAsync(100)
        await firstPass
        expect(order).toEqual(['bob', 'carol'])
        expect(maxConcurrent).toBe(1)
        expect(harness.getWriteCount()).toBe(1)

        const state = await harness.rateLimits.getState()
        const pct = (id: string) =>
          state.antigravityAccounts?.find((a) => a.accountId === id)?.rateLimits?.weekly
            ?.usedPercent
        expect([pct('bob'), pct('carol')]).toEqual([25, 40])

        // Hard 60 s minimum per account holds even when force=true; a no-change pass publishes nothing.
        vi.mocked(fetchInactiveAntigravityAccountUsage).mockClear()
        const pushes = vi.fn()
        const unsubscribe = harness.rateLimits.onStateChange(pushes)
        await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
        await vi.advanceTimersByTimeAsync(0)
        unsubscribe()
        expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()
        expect(pushes).not.toHaveBeenCalled()

        // Past 60 s but within 5 min: non-forced open still skips; forced refresh reads.
        vi.advanceTimersByTime(INACTIVE_FETCH_DEBOUNCE_MS + 1_000)
        await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
        expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()
      } finally {
        releaseTracked()
      }

      const forcedPass = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
      await vi.advanceTimersByTimeAsync(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS * 3)
      await forcedPass
      expect(vi.mocked(fetchInactiveAntigravityAccountUsage).mock.calls.map(([a]) => a.id)).toEqual(
        ['bob', 'carol', 'tracked']
      )
    })

    it('obeys R5 and skips non-host WSL targets unchanged', async () => {
      const active = makeAccount('active')
      const harness = createHarness([active, makeAccount('bob')], active.credentials)
      harness.rateLimits.setProviderUsagePolicyResolver((p) =>
        p === 'antigravity' ? 'disabled' : 'enabled'
      )
      await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
      expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()

      harness.rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
      const wslTarget: RateLimitRuntimeTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
      harness.rateLimits.setAntigravityFetchTarget(wslTarget)
      await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
      expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()
    })

    it('obeys R7: waits for active Antigravity lane to go idle before starting inactive reads', async () => {
      const active = makeAccount('active')
      const harness = createHarness([active, makeAccount('bob')], active.credentials)
      let releaseActive!: (value: ProviderRateLimits) => void
      const events: string[] = []
      vi.mocked(fetchAntigravityRateLimits).mockImplementation(
        () =>
          new Promise<ProviderRateLimits>((resolve) => {
            events.push('active-start')
            releaseActive = (val) => {
              events.push('active-end')
              resolve(val)
            }
          })
      )
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async () => {
        events.push('inactive-start')
        return okRead(15)
      })

      const activePromise = harness.rateLimits.refreshAntigravity({ allowDisabled: false })
      await vi.waitFor(() => expect(events).toEqual(['active-start']))
      const inactivePromise = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      await Promise.resolve()
      expect(events).toEqual(['active-start'])

      releaseActive(antigravityOk(10))
      await Promise.all([activePromise, inactivePromise])
      expect(events).toEqual(['active-start', 'active-end', 'inactive-start'])
    })

    it('obeys R4: holds an account after interactive sign-in stderr until explicit refresh', async () => {
      const active = makeAccount('active')
      const harness = createHarness([active, makeAccount('bob')], active.credentials)
      const hold = { kind: 'sign-in-hold' as const, refreshedCredentials: null }
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValueOnce(hold)
      await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      expect(fetchInactiveAntigravityAccountUsage).toHaveBeenCalledTimes(1)
      expect(await readStatuses(harness.rateLimits)).toEqual([
        { accountId: 'bob', status: 'sign-in-hold' }
      ])
      vi.advanceTimersByTime(MIN_REFETCH_MS + 60_000)
      await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      expect(fetchInactiveAntigravityAccountUsage).toHaveBeenCalledTimes(1)
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValueOnce(okRead(30))
      await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
      expect(fetchInactiveAntigravityAccountUsage).toHaveBeenCalledTimes(2)
      expect(await readStatuses(harness.rateLimits)).toEqual([])
    })

    it('obeys R10: CAS-writes refreshed token only while inactive with matching refresh token, and drops if switched active mid-read', async () => {
      const active = makeAccount('active')
      const bob = makeAccount('bob', fakeCred('bob', 'ref-bob', 'access-old'))
      const bobRefreshed = fakeCred('bob', 'ref-bob', 'access-new')
      const carol = makeAccount('carol', fakeCred('carol', 'ref-carol', 'access-c-old'))
      const carolRefreshed = fakeCred('carol', 'ref-carol', 'access-c-new')
      const dave = makeAccount('dave', fakeCred('dave', 'ref-dave', 'access-d-old'))
      const daveWrongRefresh = fakeCred('dave', 'ref-DIFFERENT', 'access-d-new')
      const harness = createHarness([active, bob, carol, dave], active.credentials)

      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async (account) => {
        if (account.id === 'bob') {
          return okRead(20, bobRefreshed)
        }
        if (account.id === 'carol') {
          harness.setActiveCredential(carol.credentials)
          return okRead(35, carolRefreshed)
        }
        return okRead(50, daveWrongRefresh)
      })

      const casPass = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      await vi.advanceTimersByTimeAsync(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS * 3)
      await casPass
      const saved = harness.getVault().accounts.map((a) => a.credentials)
      expect(saved.slice(1)).toEqual([bobRefreshed, carol.credentials, dave.credentials])
    })

    it('aborts in-flight inactive pass on account switch and skips agy older than 1.5.16', async () => {
      const active = makeAccount('active')
      const bob = makeAccount('bob')
      const carol = makeAccount('carol')
      const harness = createHarness([active, bob, carol], active.credentials)

      // Older agy without AGY_CLI_FORCE_FILE_TOKEN_STORAGE is skipped.
      dummyRunner.verifyVersion.mockResolvedValueOnce({ supported: true, version: '1.5.15' })
      await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()
      expect(await readStatuses(harness.rateLimits)).toEqual([
        { accountId: 'bob', status: 'old-agy' },
        { accountId: 'carol', status: 'old-agy' }
      ])
      // A failed `agy --version` is a failed read, not an old agy.
      dummyRunner.verifyVersion.mockResolvedValueOnce({ supported: false, version: null })
      await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      expect(await readStatuses(harness.rateLimits)).toEqual([
        { accountId: 'bob', status: 'failed' },
        { accountId: 'carol', status: 'failed' }
      ])

      // Account switch aborts in-flight probe and prevents probing newly-active carol.
      let probeAborted = false
      let releaseBob!: () => void
      const probed: string[] = []
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(
        async (account, _r, opts) => {
          probed.push(account.id)
          opts?.signal?.addEventListener('abort', () => {
            probeAborted = true
            releaseBob()
          })
          await new Promise<void>((resolve) => {
            releaseBob = resolve
          })
          return { kind: 'skipped' }
        }
      )
      vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(5))

      const inactiveRun = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      await vi.waitFor(() => expect(probed).toEqual(['bob']))
      harness.setActiveCredential(carol.credentials)
      await harness.rateLimits.refreshForAntigravityAccountChange(undefined, { awaitFetch: true })
      await inactiveRun

      expect(probeAborted).toBe(true)
      expect(probed).toEqual(['bob'])
      // A cancelled pass never leaves an account stuck reading.
      expect(
        (await readStatuses(harness.rateLimits))?.some((read) => read.status === 'reading')
      ).toBe(false)
    })

    it('does not deadlock when a non-aborting active refresh starts mid-inactive-pass', async () => {
      const active = makeAccount('active')
      const harness = createHarness(
        [active, makeAccount('bob'), makeAccount('carol')],
        active.credentials
      )
      const events: string[] = []
      let releaseBob!: () => void
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async (account) => {
        events.push(`inactive:${account.id}`)
        if (account.id === 'bob') {
          await new Promise<void>((resolve) => {
            releaseBob = resolve
          })
        }
        return okRead(20)
      })
      vi.mocked(fetchAntigravityRateLimits).mockImplementation(async () => {
        events.push('active')
        return antigravityOk(10)
      })

      const inactiveRun = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
      await vi.waitFor(() => expect(events).toEqual(['inactive:bob']))
      const activeRun = harness.rateLimits.refreshAntigravity({ allowDisabled: false })
      releaseBob()
      await vi.advanceTimersByTimeAsync(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS)
      await Promise.all([inactiveRun, activeRun])
      expect(events).toEqual(['inactive:bob', 'inactive:carol', 'active'])

      // Reverse ordering: active running -> inactive parks -> second active queues (no deadlock).
      vi.advanceTimersByTime(INACTIVE_FETCH_DEBOUNCE_MS + 1_000)
      events.length = 0
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async (account) => {
        events.push(`inactive:${account.id}`)
        return okRead(20)
      })
      let releaseActive!: () => void
      let activeCalls = 0
      vi.mocked(fetchAntigravityRateLimits).mockImplementation(async () => {
        activeCalls += 1
        events.push(`active:${activeCalls}`)
        if (activeCalls === 1) {
          await new Promise<void>((resolve) => {
            releaseActive = resolve
          })
        }
        return antigravityOk(10)
      })
      const active1 = harness.rateLimits.refreshAntigravity({ allowDisabled: false })
      await vi.waitFor(() => expect(events).toEqual(['active:1']))
      const [inactive2, active2] = [
        harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true),
        harness.rateLimits.refreshAntigravity({ allowDisabled: false })
      ]
      releaseActive()
      await vi.advanceTimersByTimeAsync(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS * 2)
      await Promise.all([active1, active2, inactive2])
      expect(events).toEqual(['active:1', 'active:2', 'inactive:bob', 'inactive:carol'])
    })
  }
)

describe('publishedInactiveAntigravityReads', () => {
  const accounts = ['a', 'b'].map((id, index) => ({
    accountId: id,
    email: null,
    active: index === 0,
    rateLimits: null
  }))
  const status = new Map([['b', 'reading' as const]])

  it('publishes read outcomes where inactive reads run, and never-read everywhere else', () => {
    const host = { runtime: 'host' as const, wslDistro: null }
    expect(publishedInactiveAntigravityReads(status, host, accounts, 'linux')).toEqual([
      { accountId: 'b', status: 'reading' }
    ])
    const neverRead = [{ accountId: 'b', status: 'not-read' }]
    expect(publishedInactiveAntigravityReads(status, host, accounts, 'win32')).toEqual(neverRead)
    expect(publishedInactiveAntigravityReads(status, host, accounts, 'darwin')).toEqual(neverRead)
    const wsl = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    expect(publishedInactiveAntigravityReads(status, wsl, accounts, 'linux')).toEqual(neverRead)
  })
})

describe.skipIf(process.platform === 'win32')(
  'RateLimitService.fetchInactiveAntigravityAccountsOnOpen on macOS',
  () => {
    it('skips macOS before preparing a runner or probing inactive accounts', async () => {
      const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      try {
        const active = makeAccount('active')
        const bob = {
          ...makeAccount('bob'),
          usage: [
            { target: { runtime: 'host' as const, wslDistro: null }, rateLimits: antigravityOk(88) }
          ]
        }
        const harness = createHarness([active, bob], active.credentials)
        vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(15))
        await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
        await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
        expect(prepareHostAntigravityRunner).not.toHaveBeenCalled()
        expect(fetchInactiveAntigravityAccountUsage).not.toHaveBeenCalled()
        const state = await harness.rateLimits.getState()
        expect(
          state.antigravityAccounts?.find((a) => a.accountId === 'active')?.rateLimits?.weekly
            ?.usedPercent
        ).toBe(15)
        expect(state.antigravityAccounts?.find((a) => a.accountId === 'bob')?.rateLimits).toBeNull()
        expect(state.inactiveAntigravityReads).toEqual([{ accountId: 'bob', status: 'not-read' }])
      } finally {
        platformSpy.mockRestore()
      }
    })
  }
)

describe('RateLimitService skipped and shared inactive Antigravity read statuses', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockReset()
    vi.mocked(prepareHostAntigravityRunner).mockReset().mockResolvedValue(dummyRunner)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('restores prior status or clears reading on skipped probes instead of marking them failed', async () => {
    const active = makeAccount('active')
    const bob = makeAccount('bob')
    const carol = makeAccount('carol')
    const harness = createHarness([active, bob, carol], active.credentials)

    // Seed bob as failed via a failed probe while carol has no prior status.
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async (account) => {
      if (account.id === 'bob') {
        return { kind: 'error', refreshedCredentials: null }
      }
      return { kind: 'skipped' }
    })
    const first = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
    await vi.advanceTimersByTimeAsync(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS)
    await first
    expect(await readStatuses(harness.rateLimits)).toEqual([{ accountId: 'bob', status: 'failed' }])

    // Re-running with both skipped keeps bob's prior failed status and leaves carol unset.
    vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValue({ kind: 'skipped' })
    vi.advanceTimersByTime(INACTIVE_FETCH_DEBOUNCE_MS + 1_000)
    const second = harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
    await vi.advanceTimersByTimeAsync(INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS)
    await second
    expect(await readStatuses(harness.rateLimits)).toEqual([{ accountId: 'bob', status: 'failed' }])
  })

  it('hands off shared in-flight probes before writing any non-ok status', async () => {
    const active = makeAccount('active')
    const eve = makeAccount('eve')
    const harness = createHarness([active, eve], active.credentials)
    const sharedQueue = (
      harness.rateLimits as unknown as {
        inactiveAntigravityQueue: {
          inFlightProbes: Map<string, Promise<{ outcome: { kind: string }; finishedAt: number }>>
        }
      }
    ).inactiveAntigravityQueue
    sharedQueue.inFlightProbes.set(
      'eve',
      Promise.resolve({ outcome: { kind: 'sign-in-hold' }, finishedAt: Date.now() })
    )

    await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
    expect(await readStatuses(harness.rateLimits)).toEqual([
      { accountId: 'eve', status: 'reading' }
    ])
  })
})
