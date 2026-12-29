import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/accounts/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../../antigravity/accounts/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  noteAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from '../../antigravity/login/agy-direct-login-revision'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { fetchInactiveAntigravityAccountUsage } from '../providers/antigravity/antigravity-inactive-account-usage'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import {
  prepareHostAntigravityRunner,
  type AntigravityVersionCheck
} from '../providers/antigravity/antigravity-usage-host-program'
import { RateLimitService } from './rate-limit-service'
import { INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS } from './service-inactive-antigravity'
import { INACTIVE_FETCH_DEBOUNCE_MS } from './service-types'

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
    it('CAS-writes refreshed token only while inactive with matching refresh token, and drops if switched active mid-read', async () => {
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

describe('RateLimitService Antigravity usageReading', () => {
  it('exposes in-memory host Antigravity usageReading and readingSource while isolating WSL and disabled usage display', async () => {
    const active = makeAccount('active')
    const bob = makeAccount('bob')
    const harness = createHarness([active, bob], active.credentials)
    let displayEnabled = true
    harness.rateLimits.setProviderUsagePolicyResolver((provider) =>
      provider === 'antigravity' ? (displayEnabled ? 'enabled' : 'disabled') : 'enabled'
    )
    vi.mocked(fetchAntigravityRateLimits).mockImplementation(async () => antigravityOk(15))

    expect(harness.rateLimits.usageReading('antigravity')).toBeNull()
    expect(harness.rateLimits.usageReadingAccount('antigravity')).toBeNull()

    await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    const reading = harness.rateLimits.usageReading('antigravity')
    const source1 = harness.rateLimits.usageReadingAccount('antigravity')
    expect(reading?.status).toBe('ok')
    expect(reading?.usageMetadata?.account?.id).toBe('active')
    expect(source1).not.toBeNull()
    // Same account stays referentially identical across reads.
    expect(harness.rateLimits.usageReadingAccount('antigravity')).toBe(source1)

    // Turning off Antigravity usage display hides the reading even though a suspended snapshot exists.
    displayEnabled = false
    harness.rateLimits.reconcileProviderUsage()
    expect(harness.rateLimits.usageReading('antigravity')).toBeNull()
    expect(harness.rateLimits.usageReadingAccount('antigravity')).toBeNull()
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)

    // Re-enabling usage display restores the reading from memory without extra recovery fetches.
    displayEnabled = true
    harness.rateLimits.reconcileProviderUsage()
    expect(harness.rateLimits.usageReading('antigravity')?.status).toBe('ok')
    expect(harness.rateLimits.usageReadingAccount('antigravity')).not.toBeNull()

    // Switching target to WSL hides host reading.
    harness.rateLimits.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(harness.rateLimits.usageReading('antigravity')).toBeNull()
    expect(harness.rateLimits.usageReadingAccount('antigravity')).toBeNull()

    // Switching back to host and refreshing produces a new source identity.
    harness.rateLimits.setAntigravityFetchTarget({ runtime: 'host', wslDistro: null })
    await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    const source2 = harness.rateLimits.usageReadingAccount('antigravity')
    expect(source2).not.toBeNull()
    expect(source2).not.toBe(source1)
  })

  it('invalidates cached ownerless Antigravity readings when direct login changes', async () => {
    try {
      const harness = createHarness([], null)
      vi.mocked(fetchAntigravityRateLimits).mockImplementation(async () => antigravityOk(80))

      await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
      expect(harness.rateLimits.usageReading('antigravity')?.status).toBe('ok')
      expect(harness.rateLimits.usageReading('antigravity')?.usageMetadata?.authProvenance).toBe(
        'host:direct-rev:0'
      )
      expect(harness.rateLimits.usageReadingAccount('antigravity')).not.toBeNull()

      // External direct-login transition A -> B immediately invalidates A's cached ownerless reading.
      noteAgyDirectLoginChanged()
      expect(harness.rateLimits.usageReading('antigravity')).toBeNull()
      expect(harness.rateLimits.usageReadingAccount('antigravity')).toBeNull()

      // A subsequent normal refresh stamps the new direct-login revision and becomes readable again.
      vi.mocked(fetchAntigravityRateLimits).mockImplementation(async () => antigravityOk(10))
      await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
      expect(harness.rateLimits.usageReading('antigravity')?.usageMetadata?.authProvenance).toBe(
        'host:direct-rev:1'
      )
      expect(harness.rateLimits.usageReading('antigravity')?.weekly?.usedPercent).toBe(10)
    } finally {
      resetAgyDirectLoginRevisionForTesting()
    }
  })
})
