import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/accounts/native-account-service'
import {
  createEncryptedAntigravityAccountStore,
  type StoredAntigravityAccount
} from '../../antigravity/accounts/native-account-store'
import { createHarness } from './service-inactive-antigravity.test-fixture'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import { parseUsageReadingSeriesKey } from '#shared/agent-usage/rate-limits/usage-readings-types'
import { earliestOtherCoolingDownAccountResetAt } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import { track } from '../../telemetry/client'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { sealOrcadSecret, openOrcadSecret } from '../../orcad/credentials/orcad-secret-sealing'
import { isWslGuestProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import * as selection from '../../antigravity/accounts/agy-account-selection'
import * as host from '../../antigravity/accounts/native-account-host'
import * as probe from '../../antigravity/accounts/native-account-vault-probe'
import {
  createAntigravityAccountUsageRecorder,
  createAntigravityAccountUsageRecorderForService
} from '../providers/antigravity/antigravity-account-usage'
import { fetchInactiveAntigravityAccountUsage } from '../providers/antigravity/antigravity-inactive-account-usage'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import {
  prepareHostAntigravityRunner,
  type AntigravityVersionCheck
} from '../providers/antigravity/antigravity-usage-host-program'
import { _resetAntigravityUnreadableUsageTelemetryForTests } from './antigravity-reading-fetch'
import { executeAntigravityTargetUsageRead } from './antigravity-target-usage-read'
import { RateLimitService } from './rate-limit-service'
import { INACTIVE_ANTIGRAVITY_PROBE_STAGGER_MS } from './service-inactive-antigravity'
import { INACTIVE_FETCH_DEBOUNCE_MS } from './service-types'

vi.mock('../../telemetry/client', () => ({
  track: vi.fn()
}))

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

const skipInactiveAccountPass = process.platform === 'win32' || process.platform === 'darwin'

describe.skipIf(skipInactiveAccountPass)(
  'RateLimitService.fetchInactiveAntigravityAccountsOnOpen',
  () => {
    it.each(['manual', 'automatic', 'chat', 'B then C', 'switch first'])(
      'keeps the valid login during selection (%s)',
      async (mode) => {
        const h = createHarness([makeAccount('a'), makeAccount('b')], fakeCred('a'))
        const last = mode === 'B then C'
        const guard =
          mode === 'automatic' ? { source: 'a', prepare: async () => () => {} } : undefined
        let valid = fakeCred('b')
        let selection: Promise<unknown> | undefined
        const select = () => h.service.selectAccount('b', undefined, guard)
        if (mode === 'chat') {
          h.getVault().selectedAccountId = 'b'
        }
        if (mode === 'switch first') {
          vi.mocked(prepareHostAntigravityRunner).mockImplementationOnce(async () => {
            selection = select()
            return dummyRunner
          })
        }
        const probe = vi.mocked(fetchInactiveAntigravityAccountUsage)
        probe.mockImplementationOnce(async (account, _, opts) => {
          valid = fakeCred('b', 'rotated')
          selection ??=
            mode === 'chat' ? h.service.prepareForLaunch({ mayPrompt: false }) : select()
          if (last) {
            h.getVault().accounts.push(makeAccount('c'))
            selection = Promise.all([selection, h.service.selectAccount('c')])
          }
          await vi.advanceTimersByTimeAsync(0)
          const { id: accountId, credentials: originalCredentials } = account
          const renewal = { accountId, originalCredentials, refreshedCredentials: valid }
          await opts?.saveRenewal?.(renewal)
          return okRead(25)
        })
        await h.rateLimits.fetchInactiveAntigravityAccountsOnOpen()
        await selection
        expect(h.getVault().accounts[1].credentials === valid).toBe(true)
        expect(h.getVault().selectedAccountId).toBe(last ? 'c' : 'b')
        expect(h.writes[0] === valid).toBe(true)
        expect(h.writes.at(-1) === (last ? fakeCred('c') : valid)).toBe(true)
      }
    )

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

    it("reads the computer's own login only while agy won't renew it, apart from a saved account", async () => {
      using _on = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
      const saved = [makeAccount('active'), makeAccount('bob')]
      const harness = createHarness(saved, null, null, '/unused')
      const read = vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValue(okRead(18))
      const account = { id: null, email: 'computer@example.com' }
      // An hour left, asleep during the pass, nine minutes, unknown: only the first starts agy.
      for (const [time, key = 'expiry'] of [['12:00'], ['12:06'], ['12:51'], ['15:00', 'other']]) {
        vi.setSystemTime(Date.parse(`2026-12-08T${time}:00Z`))
        vi.mocked(prepareHostAntigravityRunner).mockImplementation(async () => {
          vi.advanceTimersByTime(time === '12:06' ? 50 * 60_000 : 0)
          return dummyRunner
        })
        harness.setActiveCredential(fakeCred('computer').replace('expiry', key))
        await harness.rateLimits.readAntigravityCliLoginUsage()
        const { antigravityCliLogin: own } = await harness.rateLimits.getState()
        expect(own).toMatchObject({ updatedAt: START, usageMetadata: { account } })
        expect(read).toHaveBeenCalledTimes(1)
      }
      // Choosing the computer's login doesn't put a saved account with the same login in use.
      harness.setActiveCredential(fakeCred('active'))
      harness.getVault().selectedAccountId = null
      const target = { runtime: 'host', wslDistro: null } as const
      const { login, accounts } = await harness.recorder.readSnapshot(target)
      const result = [login?.accountId, accounts[0].active, harness.getWriteCount()]
      expect(result).toEqual(['active', false, 0])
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
          refreshedCredentials: renewed,
          limits: antigravityOk(30)
        }
      ])
      expect(harness.getVault().accounts[1].credentials === renewed).toBe(true)
      expect(harness.getVault().accounts[1].email).toBe('bob@example.com')
      expect(
        harness.getVault().accounts[1].usage?.[0].rateLimits.usageMetadata?.account?.email
      ).toBeNull()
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

it.skipIf(process.platform === 'win32' || isWslGuestProcess())(
  'keeps system usage out of a locked private account on a native host',
  async () => {
    using _on = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
    const active = makeAccount('active')
    const harness = createHarness([active], active.credentials, new Error('locked'))
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42))
    const state = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(state.antigravity?.status).toBe('unavailable')
    expect(state.antigravity?.weekly).toBeNull()
    expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()
  }
)

describe('Shared login usage when saved Antigravity accounts cannot be opened', () => {
  beforeEach(() => {
    vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(false)
  })

  const tempDirs: string[] = []

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'orca-agy-unreadable-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    vi.restoreAllMocks()
    _resetAntigravityUnreadableUsageTelemetryForTests()
    _resetSecretStoreForTests()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true })
    }
  })

  const active = makeAccount('active')
  const target = { runtime: 'host', wslDistro: null } as const
  const locked = () => createHarness([active], active.credentials, new Error('locked'))

  it('discards a result if the list opens while agy runs', async () => {
    const h = locked()
    vi.mocked(fetchAntigravityRateLimits).mockImplementationOnce(async () => {
      h.setReadError(null)
      await h.rateLimits.syncAntigravityAccountsSnapshot()
      return antigravityOk(42)
    })
    const state = await h.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(state.antigravityAccounts).toHaveLength(1)
    expect(state.antigravity?.weekly).toBeNull()
  })

  it('clears settled ownerless usage on publish without another refresh', async () => {
    const h = locked()
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42))
    const first = await h.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(first.antigravity?.weekly?.usedPercent).toBe(42)
    h.setReadError(null)
    await h.rateLimits.syncAntigravityAccountsSnapshot()
    const state = await h.rateLimits.getState()
    expect(state.antigravityAccounts).toHaveLength(1)
    expect(state.antigravity).toBeNull()
  })

  it('does not restore an ownerless reading after hide, recovery with account A, and show', async () => {
    const h = locked()
    let visible = true
    h.rateLimits.setProviderUsagePolicyResolver((provider) =>
      provider === 'antigravity' ? (visible ? 'enabled' : 'disabled') : 'disabled'
    )
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(42, START))
    const first = await h.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(first.antigravity?.weekly?.usedPercent).toBe(42)

    visible = false
    h.rateLimits.reconcileProviderUsage()
    h.setReadError(null)
    await h.rateLimits.syncAntigravityAccountsSnapshot()

    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(17, START + 1_000))
    visible = true
    h.rateLimits.reconcileProviderUsage()
    const immediately = await h.rateLimits.getState()
    expect(immediately.antigravity?.weekly?.usedPercent).not.toBe(42)
    expect(immediately.antigravityAccounts).toHaveLength(1)
  })

  it.skipIf(skipInactiveAccountPass)(
    'remembers saved accounts opened only by the inactive pass when the vault locks again',
    async () => {
      const bob = makeAccount('bob')
      const h = createHarness([active, bob], active.credentials, new Error('locked'))
      vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42, START))
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockResolvedValue(okRead(7))

      await h.rateLimits.refreshAntigravity({ allowDisabled: false })
      h.setReadError(null)
      await h.rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
      h.setReadError(new Error('locked'))

      const state = await h.rateLimits.refreshAntigravity({ allowDisabled: false })
      expect(state.antigravity?.status).toBe('error')
      expect(state.antigravity?.weekly).toBeNull()
    }
  )

  it('remembers saved accounts loaded only by listAccounts when the vault locks again', async () => {
    const h = locked()
    await h.rateLimits.syncAntigravityAccountsSnapshot()
    expect(h.service.savedAccounts.loaded).toBe(false)
    h.setReadError(null)
    await h.service.listAccounts()
    expect(h.service.savedAccounts.loaded).toBe(true)
    h.setReadError(new Error('locked'))
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42, START))
    const state = await h.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(0)
    expect(state.antigravity?.status).toBe('error')
  })

  it('remembers a loaded host after switching to WSL and back', async () => {
    const h = createHarness([active], active.credentials)
    await h.rateLimits.syncAntigravityAccountsSnapshot()
    h.setReadError(new Error('locked'))
    h.rateLimits.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    h.rateLimits.setAntigravityFetchTarget(target)
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42))
    const state = await h.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(state.antigravity?.status).toBe('error')
  })

  it('shares last-account removal between live and target reads', async () => {
    const h = createHarness([active], active.credentials)
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42))
    await h.rateLimits.readAntigravityUsageForTarget(target, true)
    h.getVault().accounts = []
    h.getVault().selectedAccountId = null
    await h.rateLimits.syncAntigravityAccountsSnapshot()
    h.setReadError(new Error('locked'))
    const result = await h.rateLimits.readAntigravityUsageForTarget(target, true)
    expect(result.reading?.usageMetadata?.authProvenance).toBe('host:accounts-unreadable')
  })

  it('blocks a failed file probe after the live list opened', async () => {
    const h = createHarness([active], active.credentials)
    await h.rateLimits.syncAntigravityAccountsSnapshot()
    vi.spyOn(host, 'getAntigravityAccountVaultPath').mockReturnValue(
      join(await makeTempDir(), 'vault')
    )
    vi.spyOn(host, 'getAntigravityAccountService').mockResolvedValue(h.service)
    vi.spyOn(probe, 'probeAntigravityUsageVault').mockResolvedValue({
      status: 'error',
      error: new Error('denied')
    })
    const service = new RateLimitService()
    service.setAntigravityAccountUsageRecorder(createAntigravityAccountUsageRecorder())
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42))
    const result = await service.readAntigravityUsageForTarget(target, true)
    expect(result.reading?.status).toBe('error')
  })

  it('asks agy on cold start when store.read rejects, keeps numbers ownerless and out of history and automatic switching', async () => {
    vi.useRealTimers()
    vi.mocked(track).mockClear()
    const dir = await makeTempDir()
    const historyStore = new UsageReadingsStore(join(dir, 'readings.json'), {
      now: () => START,
      debounceMs: 1
    })
    const harness = locked()
    harness.rateLimits.setReadingsStore(historyStore)
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(42, START))

    const state = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })

    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
    expect(state.antigravity?.status).toBe('ok')
    expect(state.antigravity?.weekly?.usedPercent).toBe(42)
    expect(state.antigravity?.usageMetadata?.account).toEqual({ id: null, email: null })
    expect(state.antigravity?.usageMetadata?.authProvenance).toBe('host:accounts-unreadable')
    expect(state.antigravity?.usageMetadata?.readingAccount).toBeUndefined()
    expect(harness.getWriteCount()).toBe(0)
    expect(state.antigravityAccounts).toEqual([])
    expect(harness.rateLimits.cachedAntigravityAccounts()).toEqual([])
    expect(
      earliestOtherCoolingDownAccountResetAt(
        'antigravity',
        { automaticAccountSwitching: true },
        START,
        harness.rateLimits
      )
    ).toBeUndefined()

    await historyStore.flush()
    const snapshot = await historyStore.getSnapshot()
    expect(
      Object.keys(snapshot.series).filter(
        (key) => parseUsageReadingSeriesKey(key)?.provider === 'antigravity'
      )
    ).toEqual([])

    // Second unreadable refresh must not emit a duplicate telemetry event for the same runtime.
    await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    const hostTelemetryCalls = vi
      .mocked(track)
      .mock.calls.filter(([name]) => name === 'antigravity_unreadable_usage_result')
    expect(hostTelemetryCalls).toHaveLength(1)
    expect(hostTelemetryCalls[0]?.[1]).toEqual({ runtime: 'host', outcome: 'ok' })
    expect(
      eventSchemas.antigravity_unreadable_usage_result.safeParse(hostTelemetryCalls[0]?.[1]).success
    ).toBe(true)
  })

  it('drops ownerless numbers when the vault becomes readable with account A and the next read errors', async () => {
    vi.useRealTimers()
    const dir = await makeTempDir()
    const historyStore = new UsageReadingsStore(join(dir, 'readings.json'), {
      now: () => START,
      debounceMs: 1
    })
    const harness = locked()
    harness.rateLimits.setReadingsStore(historyStore)
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(42, START))

    const first = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(first.antigravity?.status).toBe('ok')
    expect(first.antigravity?.weekly?.usedPercent).toBe(42)

    harness.setReadError(null)
    let fetching: ProviderRateLimits | null = null
    vi.mocked(fetchAntigravityRateLimits).mockImplementationOnce(async () => {
      fetching = (await harness.rateLimits.getState()).antigravity
      return {
        provider: 'antigravity',
        session: null,
        weekly: null,
        updatedAt: START + 1_000,
        error: 'network error',
        status: 'error',
        usageMetadata: { source: 'cli', failureKind: 'network', authProvenance: 'host' }
      }
    })

    const second = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(fetching).toMatchObject({ status: 'fetching', weekly: null })
    expect(second.antigravity?.status).toBe('error')
    expect(second.antigravity?.weekly).toBeNull()
    expect(second.antigravityAccounts).toHaveLength(1)
    expect(second.antigravityAccounts?.[0]?.rateLimits).toBeNull()

    await historyStore.flush()
    const snapshot = await historyStore.getSnapshot()
    expect(
      Object.keys(snapshot.series).filter(
        (key) => parseUsageReadingSeriesKey(key)?.provider === 'antigravity'
      )
    ).toEqual([])
  })

  const wslContext = (
    recorder: ReturnType<typeof createHarness>['recorder'],
    providerSignal: AbortSignal
  ) => ({
    target: { runtime: 'wsl' as const, wslDistro: 'Ubuntu' },
    targetKey: 'wsl:ubuntu',
    explicit: true,
    providerSignal,
    isStoppedOrDisabled: () => false,
    getLiveFetchTarget: () => target,
    getLiveGeneration: () => 0,
    isLiveLaneFetching: () => false,
    waitForLiveLaneIdle: async () => {},
    shouldRefreshLiveLaneNow: () => false,
    fetchLiveLane: async () => {},
    readLiveLaneSnapshot: () => ({ reading: null, accounts: [] }),
    recorder
  })

  it('returns ownerless usage on target and WSL lanes when accounts cannot be opened', async () => {
    vi.useRealTimers()
    const harness = locked()
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(67, START))

    const hostResult = await harness.rateLimits.readAntigravityUsageForTarget(
      { runtime: 'host', wslDistro: null },
      true
    )
    expect(hostResult.reading?.status).toBe('ok')
    expect(hostResult.reading?.weekly?.usedPercent).toBe(67)
    expect(hostResult.reading?.usageMetadata?.account).toEqual({ id: null, email: null })
    expect(hostResult.reading?.usageMetadata?.authProvenance).toBe('host:accounts-unreadable')
    expect(hostResult.accounts).toEqual([])

    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue({
      ...antigravityOk(67, START),
      usageMetadata: { authProvenance: 'wsl:ubuntu' }
    })
    const wslController = new AbortController()
    const wslResult = await executeAntigravityTargetUsageRead(
      wslContext(harness.recorder, wslController.signal),
      wslController.signal
    )
    expect(wslResult.reading?.status).toBe('ok')
    expect(wslResult.reading?.weekly?.usedPercent).toBe(67)
    expect(wslResult.reading?.usageMetadata?.account).toEqual({ id: null, email: null })
    expect(wslResult.reading?.usageMetadata?.authProvenance).toBe('wsl:ubuntu:accounts-unreadable')
    expect(wslResult.accounts).toEqual([])
  })

  it('stays unconfirmed with 0 agy runs when vault is readable but login is unreadable', async () => {
    vi.useRealTimers()
    const harness = createHarness([active], null)

    const state = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(0)
    expect(state.antigravity?.status).toBe('error')
    expect(state.antigravity?.error).toContain('could not confirm which account it belongs to')
  })

  it('stays unconfirmed when a saved list is already loaded in memory and then becomes unreadable on live and WSL/target lanes', async () => {
    vi.useRealTimers()
    const harness = createHarness([active], active.credentials)
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(25, START))

    // Live lane loads [active] first, then vault becomes unreadable.
    const initial = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(initial.antigravityAccounts).toHaveLength(1)
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)

    harness.setReadError(new Error('keychain locked'))
    const afterLock = await harness.rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
    expect(afterLock.antigravity?.status).toBe('error')
    expect(afterLock.antigravity?.error).toContain('could not confirm which account it belongs to')
    expect(afterLock.antigravityAccounts).toHaveLength(1)

    // WSL/target lane loads [active] first, then vault becomes unreadable.
    const targetHarness = createHarness([active], active.credentials)
    const wslController = new AbortController()
    const wslFirst = await executeAntigravityTargetUsageRead(
      wslContext(targetHarness.recorder, wslController.signal),
      wslController.signal
    )
    expect(wslFirst.reading?.status).toBe('ok')
    expect(wslFirst.accounts).toHaveLength(1)

    targetHarness.setReadError(new Error('keychain locked'))
    const callsBefore = vi.mocked(fetchAntigravityRateLimits).mock.calls.length
    const wslSecond = await executeAntigravityTargetUsageRead(
      wslContext(targetHarness.recorder, wslController.signal),
      wslController.signal
    )
    expect(vi.mocked(fetchAntigravityRateLimits).mock.calls.length).toBe(callsBefore)
    expect(wslSecond.reading?.status).toBe('error')
    expect(wslSecond.reading?.error).toContain('could not confirm which account it belongs to')
  })

  it('stays unconfirmed on non-unreadable snapshot errors such as unexpected rejections', async () => {
    vi.useRealTimers()
    const rateLimits = new RateLimitService()
    rateLimits.setAntigravityAccountUsageRecorder({
      readSnapshot: async () => {
        throw new Error('unexpected failure')
      },
      finish: async () => null,
      seedCachedUsage: async () => []
    })

    const state = await rateLimits.refreshAntigravity({ allowDisabled: false })
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(0)
    expect(state.antigravity?.status).toBe('error')
    expect(state.antigravity?.error).toContain('could not confirm which account it belongs to')
  })

  it('leaves a byte-flipped encrypted vault file byte-for-byte identical while returning ownerless usage', async () => {
    vi.useRealTimers()
    const dir = await makeTempDir()
    const vaultPath = join(dir, 'antigravity-accounts.enc')
    const key = Buffer.alloc(32, 7)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'host-key', warning: 'fixture' }),
      encryptString: (plaintext) => sealOrcadSecret(key, plaintext),
      decryptString: (bytes) => openOrcadSecret(key, bytes)
    })
    const store = createEncryptedAntigravityAccountStore(vaultPath)
    await store.write({ accounts: [active], selectedAccountId: active.id })
    const beforeBytes = await readFile(vaultPath)
    beforeBytes[beforeBytes.length - 1] ^= 1
    await writeFile(vaultPath, beforeBytes)

    const backend: AntigravityCredentialBackend = {
      read: async () => null,
      readWithoutPrompt: async () => ({ credential: null }),
      write: async () => {}
    }
    const rateLimits = new RateLimitService()
    rateLimits.setAntigravityAccountUsageRecorder(
      createAntigravityAccountUsageRecorderForService(
        new AntigravityAccountService(store, backend, () => Date.now())
      )
    )
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(55, START))

    const state = await rateLimits.refreshAntigravity({ allowDisabled: false })
    const afterBytes = await readFile(vaultPath)

    expect(state.antigravity?.status).toBe('ok')
    expect(state.antigravity?.weekly?.usedPercent).toBe(55)
    expect(state.antigravity?.usageMetadata?.authProvenance).toBe('host:accounts-unreadable')
    expect(afterBytes.equals(beforeBytes)).toBe(true)
  })
})
