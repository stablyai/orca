import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/accounts/native-account-service'
import type {
  AntigravityAccountStore,
  StoredAntigravityAccount
} from '../../antigravity/accounts/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  noteAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from '../../antigravity/login/agy-direct-login-revision'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../providers/antigravity/antigravity-usage-fetcher', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchAntigravityRateLimits: vi.fn()
}))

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

function createHarness(
  accounts: StoredAntigravityAccount[],
  activeCredential: string | null,
  readError: Error | null = null
) {
  const store: AntigravityAccountStore = {
    read: async () => {
      if (readError) {
        throw readError
      }
      return structuredClone({ selectedAccountId: accounts[0]?.id ?? null, accounts })
    },
    write: async () => {}
  }
  const read = async () =>
    activeCredential ? parseAntigravityNativeCredential(activeCredential) : null
  const backend: AntigravityCredentialBackend = {
    read,
    readWithoutPrompt: async () => ({ credential: await read() }),
    write: async () => {}
  }
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(
      new AntigravityAccountService(store, backend, Date.now)
    )
  )
  return { rateLimits }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  vi.mocked(fetchAntigravityRateLimits).mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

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

  it('withholds numbers whose payer is unknown because saved accounts cannot be opened', async () => {
    const harness = createHarness([makeAccount('active')], null, new Error('locked'))
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(10))

    const state = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(state.antigravity?.weekly?.usedPercent).toBe(10)
    expect(harness.rateLimits.usageReading('antigravity')).toBeNull()
    expect(harness.rateLimits.usageReadingAccount('antigravity')).toBeNull()
  })
})
