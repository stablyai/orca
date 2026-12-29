import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const actualUsage = await vi.importActual<{
  fetchInactiveAntigravityAccountUsage: typeof fetchInactiveAntigravityAccountUsage
}>('../providers/antigravity/antigravity-inactive-account-usage')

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

const okRead = (usedPercent: number) => ({
  kind: 'ok' as const,
  limits: antigravityOk(usedPercent)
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
  const service = new AntigravityAccountService(store, backend, () => Date.now())
  const recorder = createAntigravityAccountUsageRecorderForService(service)
  rateLimits.setAntigravityAccountUsageRecorder(recorder)
  return {
    rateLimits,
    recorder,
    service,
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
    it.each([
      ['success', 'other active'],
      ['success', 'no login'],
      ['success', 'selected during read'],
      ['quota error', 'inactive'],
      ['timeout', 'inactive'],
      ['cancel', 'inactive'],
      ['throw', 'inactive']
    ])('handles a rotated login after %s (%s)', async (ending, selection) => {
      const active = makeAccount('active')
      const bob = { ...makeAccount('bob'), signedOutAt: START - 1 }
      const harness =
        selection === 'no login'
          ? createHarness([bob], null)
          : createHarness([active, bob], active.credentials)
      if (selection === 'other active' || selection === 'no login') {
        harness.getVault().selectedAccountId = bob.id
      }
      const renewed = JSON.stringify({
        auth_method: 'consumer',
        token: { access_token: 'renewed', refresh_token: 'rotated' }
      })
      const root = await mkdtemp(join(tmpdir(), 'agy-renew-'))
      try {
        const cli = join(root, '.gemini', 'antigravity-cli')
        await mkdir(cli, { recursive: true })
        await writeFile(join(cli, 'installation_id'), 'fixture')
        vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(
          (account, runner, options) =>
            actualUsage.fetchInactiveAntigravityAccountUsage(
              account,
              {
                ...runner,
                homePath: root,
                async run(_args, _timeout, opts) {
                  await writeFile(
                    join(opts!.cwd!, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
                    renewed
                  )
                  if (selection === 'selected during read') {
                    harness.getVault().selectedAccountId = bob.id
                    harness.setActiveCredential(null)
                  }
                  if (ending === 'cancel') {
                    harness.rateLimits.stop()
                  }
                  if (ending === 'throw') {
                    throw new Error('runner stopped')
                  }
                  const replied = ending === 'success' || ending === 'cancel'
                  return {
                    code: replied ? 0 : 1,
                    signal: null,
                    stderr: '',
                    timedOut: ending === 'timeout',
                    stdout: replied
                      ? '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.8,"reset_time":"2026-12-12T00:00:00Z","disabled":false}]}]}}}'
                      : ''
                  }
                }
              },
              { ...options, usageRootDir: root }
            )
        )
        await harness.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
        const saved = harness.getVault().accounts.at(-1)!
        const expected = selection === 'selected during read' ? bob.credentials : renewed
        expect(saved.credentials === expected).toBe(true)
        expect(harness.getWriteCount()).toBe(1)
        expect(saved.signedOutAt).toBe(ending === 'success' ? undefined : START - 1)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

    it('keeps a legacy login address through rotation so signing in again reuses its row', async () => {
      const active = makeAccount('active')
      const login = (grant: string, email?: string) =>
        JSON.stringify({
          auth_method: 'consumer',
          id_token_email: email,
          token: { access_token: 'fixture', refresh_token: grant }
        })
      const bob = {
        ...makeAccount('bob', login('original', 'bob@example.com')),
        subject: null,
        email: null
      }
      const harness = createHarness([active, bob], active.credentials)
      const renewed = login('rotated')
      await harness.recorder.recordInactiveReadings!({ runtime: 'host', wslDistro: null }, [
        {
          accountId: bob.id,
          originalCredentials: bob.credentials,
          refreshedCredentials: renewed
        }
      ])
      expect(harness.getVault().accounts[1].credentials === renewed).toBe(true)
      expect(harness.getVault().accounts[1].email).toBe('bob@example.com')
      harness.setActiveCredential(fakeCred('bob', 'new-sign-in'))
      const state = await harness.service.addCurrentAccount()
      expect(state.accounts.map((account) => account.id)).toEqual(['active', 'bob'])
    })

    it('keeps an unchanged-grant renewal when the saved row is among ambiguous matches', async () => {
      const active = makeAccount('active')
      const bob = makeAccount('bob')
      const duplicate = { ...bob, id: 'duplicate', subject: null, email: null }
      const harness = createHarness([active, bob, duplicate], active.credentials)
      const renewed = JSON.stringify({
        auth_method: 'consumer',
        token: { access_token: 'renewed', refresh_token: 'ref-bob' }
      })
      await harness.recorder.recordInactiveReadings!({ runtime: 'host', wslDistro: null }, [
        {
          accountId: bob.id,
          originalCredentials: bob.credentials,
          refreshedCredentials: renewed
        }
      ])
      expect(harness.getVault().accounts[1].credentials === renewed).toBe(true)
      expect(harness.getVault().accounts[2].credentials === duplicate.credentials).toBe(true)
    })

    it('only refreshes unchanged inactive logins across selection, replacement and identity races', async () => {
      const active = makeAccount('active')
      const accounts = ['bob', 'carol', 'dave', 'eve', 'fred'].map((id) => makeAccount(id))
      const harness = createHarness([active, ...accounts], active.credentials)
      const replacement = fakeCred('dave', 'replacement')
      const inputs = accounts.map(({ id, credentials }) => ({
        accountId: id,
        originalCredentials: credentials,
        refreshedCredentials: fakeCred(
          id === 'fred' ? 'other' : id,
          id === 'bob' ? 'rotated' : `ref-${id}`,
          'new'
        )
      }))
      harness.getVault().selectedAccountId = 'carol'
      harness.getVault().accounts[3].credentials = replacement
      harness.setActiveCredential(accounts[3].credentials)
      await harness.recorder.recordInactiveReadings!({ runtime: 'host', wslDistro: null }, inputs)
      const saved = harness.getVault().accounts
      expect(saved[1].credentials === fakeCred('bob', 'rotated', 'new')).toBe(true)
      expect(saved[2].credentials === accounts[1].credentials).toBe(true)
      expect(saved[3].credentials === replacement).toBe(true)
      expect(saved[4].credentials === accounts[3].credentials).toBe(true)
      expect(saved[5].credentials === accounts[4].credentials).toBe(true)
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
