import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { harness as nativeHarness } from '../../antigravity/accounts/native-account-test-fixtures'
import { storedAntigravityReading } from '../../antigravity/accounts/native-account-usage-schema'
import { agyCooldownKey } from '../../antigravity/accounts/agy-quota-group'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '#shared/settings/account-fallback-cooldowns'
import { prepareHostAntigravityRunner } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { fetchInactiveAntigravityAccountUsage } from '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage'
import {
  createAgyHarness,
  stopAgyHarnessRateLimits,
  storedAccount,
  SOURCE,
  DESTINATION,
  THIRD,
  FOURTH
} from './automatic-antigravity-account-switch.test-fixture'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { fetchInactiveClaudeAccountUsage } from '../../rate-limits/providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../../rate-limits/providers/codex/codex-fetcher'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit,
  type AutomaticAccountSwitchCut
} from './automatic-account-switch'

vi.mock('../../rate-limits/providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.mocked(fetchCodexRateLimits).mockReset()
  vi.mocked(fetchInactiveClaudeAccountUsage).mockReset()
  installClaudeProfileRouter(undefined)
})

function codexSubscription(email: string, accountId: string): string {
  const idToken = [
    encodeJwtPart({ alg: 'none', typ: 'JWT' }),
    encodeJwtPart({
      email,
      'https://api.openai.com/auth': { workspace_account_id: `ws-${accountId}` }
    }),
    ''
  ].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: `provider-${accountId}`,
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

function makeCodexFixture(root: string, ids: readonly string[], sourceHome?: string) {
  installFakeAppEnvironment({ getPath: () => root })
  const accounts: CodexManagedAccount[] = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: createManagedAuth(root, id, codexSubscription(`${id}@example.test`, id)),
    providerAccountId: `provider-${id}`,
    workspaceAccountId: `ws-${id}`,
    workspaceLabel: null,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    lastAuthenticatedAt: NOW - HOUR
  }))
  const rolloutDir = join(sourceHome ?? accounts[0].managedHomePath, 'sessions', '2026', '12', '07')
  mkdirSync(rolloutDir, { recursive: true })
  const transcriptPath = join(rolloutDir, 'rollout-2026-12-07T00-00-00-fixture.jsonl')
  writeFileSync(transcriptPath, '{}\n')
  const settings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexManagedAccounts: accounts,
    activeCodexManagedAccountId: ids[0],
    activeCodexManagedAccountIdsByRuntime: { host: ids[0], wsl: {} },
    providerAccountOrder: { codex: [...ids] }
  }
  return { settings, accounts, transcriptPath }
}

function makeCut(homePath: string, turnItemId: string, now: number): AutomaticAccountSwitchCut {
  const home = { variable: 'CODEX_HOME' as const, path: homePath }
  return {
    id: 'chat-1',
    record: agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'codex',
      accountHome: home
    }),
    home,
    cut: {
      chain: 0,
      fence: 1,
      turnItemId,
      turnEndedAt: now - 1_000,
      resetsAt: now + HOUR
    }
  }
}

it('ban-safety proof: zero switch-driven HTTP, CLI shim, or credential writes; manual pick & late rollback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-auto-switch-ban-safety-'))
  const shimBin = join(root, 'bin')
  const shimLog = join(root, 'cli-invocations.log')
  mkdirSync(shimBin, { recursive: true })
  for (const bin of ['agy', 'codex', 'claude']) {
    writeFileSync(join(shimBin, bin), `#!/bin/sh\necho "${bin} $*" >> "${shimLog}"\nexit 1\n`, {
      mode: 0o755
    })
  }
  let httpHits = 0
  const server = createServer((_req, res) => {
    httpHits += 1
    res.writeHead(500).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const baseUrl = `http://127.0.0.1:${addr && typeof addr === 'object' ? addr.port : 0}`
  const rl = new RateLimitService()
  try {
    const fixture = makeCodexFixture(root, ['a', 'b', 'c'])
    const authBPath = join(fixture.accounts[1].managedHomePath, 'auth.json')
    const authBefore = readFileSync(authBPath, 'utf8')
    rl.setProviderUsagePolicyResolver(() => 'enabled')
    const codexFetch = vi.spyOn(rl['parts'].queue, 'fetchCodex').mockResolvedValue(undefined)
    const claudeFetch = vi.spyOn(rl['parts'].queue, 'fetchClaude').mockResolvedValue(undefined)
    const agyFetch = vi.spyOn(rl['parts'].antigravity.lane, 'fetch').mockResolvedValue(undefined)
    let settings = fixture.settings
    const runBanSwitch = (
      turnId: string,
      now: () => number,
      over: Partial<Parameters<typeof switchAccountAfterLimit>[1]>
    ) =>
      switchAccountAfterLimit(
        {
          provider: 'codex',
          cuts: [makeCut(fixture.accounts[0].managedHomePath, turnId, now())],
          isCurrent: () => true,
          commitAtCut: (_t, run) => run()
        },
        {
          lane: MANAGED_ACCOUNT_LANES.codex,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits: rl,
          launchEnv: () => ({
            PATH: `${shimBin}:${process.env.PATH ?? ''}`,
            OPENAI_BASE_URL: baseUrl,
            ANTHROPIC_BASE_URL: baseUrl
          }),
          launchHome: async () => ({
            variable: 'CODEX_HOME',
            path: fixture.accounts[0].managedHomePath
          }),
          transcript: async () => fixture.transcriptPath,
          canPrepare: () => true,
          select: vi.fn(),
          now,
          ...over
        }
      )
    expect(
      await runBanSwitch('turn-ban', () => NOW, {
        select: async (id, beforeCommit) => {
          beforeCommit(() => true)
          await rl.refreshForCodexAccountChange('a', undefined, { skipFetch: true })
          await rl.refreshForClaudeAccountChange('a', undefined, { skipFetch: true })
          await rl.refreshForAntigravityAccountChange(undefined, { skipFetch: true })
          return { activeAccountId: id }
        }
      })
    ).toMatchObject({ movedTo: 'b@example.test' })
    expect([httpHits, readFileSync(authBPath, 'utf8')]).toEqual([0, authBefore])
    expect(() => readFileSync(shimLog, 'utf8')).toThrow()
    expect([codexFetch, claudeFetch, agyFetch].every((s) => s.mock.calls.length === 0)).toBe(true)
    expect(
      await runBanSwitch('turn-manual-race', () => NOW + 1_000, {
        launchHome: async () => {
          settings = {
            ...settings,
            activeCodexManagedAccountId: 'c',
            activeCodexManagedAccountIdsByRuntime: { host: 'c', wsl: {} }
          }
          return { variable: 'CODEX_HOME', path: fixture.accounts[0].managedHomePath }
        }
      })
    ).toBeUndefined()
    expect(settings.activeCodexManagedAccountId).toBe('c')
    agyFetch.mockImplementationOnce(() => new Promise(() => {}))
    await rl.refreshForAntigravityAccountChange(undefined)
    let rejectLateSelect!: (err: Error) => void
    let clockNow = NOW + 2_000
    settings = makeCodexFixture(root, ['a', 'b', 'c']).settings
    expect(
      await runBanSwitch('turn-late-reject', () => clockNow, {
        select: (_id, beforeCommit) => {
          beforeCommit(() => true)
          clockNow += 20_000
          return new Promise((_res, rej) => {
            rejectLateSelect = rej
          })
        }
      })
    ).toBeUndefined()
    expect(settings.accountCooldowns?.codex?.['v1:m:a:all']).toBeGreaterThan(NOW)
    rejectLateSelect(new Error('late pre-publish failure'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settings.accountCooldowns?.codex?.['v1:m:a:all']).toBeUndefined()
  } finally {
    rl.stop()
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['room', 'fresh', 'elapsed', 'failed', 'late', 'manual'] as const)(
  'checks unread blocks once before giving up (%s)',
  async (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-reread-'))
    const rateLimits = new RateLimitService()
    try {
      const ids =
        scenario === 'late' ? [...'abcdefghijkl'] : scenario === 'fresh' ? [...'acb'] : ['a', 'b']
      let clock = NOW
      const { accounts, settings: initial, transcriptPath } = makeCodexFixture(root, ids)
      const marks = Object.fromEntries(
        accounts
          .slice(1)
          .map(({ id }) => [`v1:m:${id}:all`, NOW + (scenario === 'elapsed' ? 1_000 : HOUR)])
      )
      let settings = { ...initial, accountCooldowns: { codex: marks } }
      rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
      rateLimits.setInactiveCodexAccountsResolver(() =>
        accounts.slice(1).map(({ id, managedHomePath }) => ({
          id,
          readingAccount: { accountId: id, runtime: 'host', wslDistro: null },
          resolveHome: () => ({ kind: 'ready', managedHomePath })
        }))
      )
      const { makeReading } = await import('./automatic-switch.test-fixture')
      if (scenario === 'fresh') {
        const full = makeReading('codex', 'c', { weekly: [100, NOW + HOUR], updatedAt: NOW })
        rateLimits['parts'].inactiveCodex.cache.set('c', full)
      }
      const pending = Promise.withResolvers<void>()
      const entered = Promise.withResolvers<void>()
      vi.mocked(fetchCodexRateLimits).mockImplementation(async (options) => {
        const id = options!.readingAccount!.accountId!
        if (scenario === 'elapsed') {
          clock += 2_000
        }
        if (scenario === 'failed' || scenario === 'elapsed') {
          throw new Error('offline')
        }
        if (scenario === 'manual') {
          settings = { ...settings, activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} } }
        }
        if (scenario === 'late') {
          entered.resolve()
          await pending.promise
        }
        return makeReading('codex', id, {
          weekly: [id === ids.at(-1) ? 10 : 100, NOW + HOUR],
          updatedAt: NOW
        })
      })
      const moves: string[] = []
      const run = () =>
        switchAccountAfterLimit(
          {
            provider: 'codex',
            cuts: [makeCut(accounts[0].managedHomePath, 'stop', NOW)],
            isCurrent: () => true,
            commitAtCut: (_, run) => run()
          },
          {
            lane: MANAGED_ACCOUNT_LANES.codex,
            settings: () => settings,
            saveState: (patch) => {
              Object.assign(settings, patch)
            },
            rateLimits,
            launchEnv: () => ({}),
            launchHome: async () => ({ variable: 'CODEX_HOME', path: accounts[0].managedHomePath }),
            transcript: async () => transcriptPath,
            canPrepare: () => true,
            now: () => clock,
            select: async (id, commit) => {
              commit(() => true)
              moves.push(id)
              return { activeAccountId: id }
            }
          }
        )
      if (scenario === 'late') {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      }
      const result = run()
      if (
        scenario === 'late' &&
        (await Promise.race([entered.promise.then(() => true), result.then(() => false)]))
      ) {
        await vi.advanceTimersByTimeAsync(10001)
      }
      const outcome = await result
      const helped = scenario === 'room' || scenario === 'fresh' || scenario === 'elapsed'
      expect(moves).toEqual(helped ? ['b'] : [])
      if (scenario === 'fresh') {
        expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)
      }
      if (scenario === 'manual') {
        expect(settings.activeCodexManagedAccountIdsByRuntime.host).toBe('b')
      } else {
        expect(outcome).toMatchObject({
          reread: helped ? 'helped' : scenario === 'late' ? 'timeout' : 'no_help'
        })
      }
      if (scenario === 'late') {
        pending.resolve()
        await vi.advanceTimersByTimeAsync(21_000)
        await run()
        expect(moves).toEqual(['l'])
      }
    } finally {
      rateLimits.stop()
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it.each([true, false])('leaves the account menu its own reading (refresh %s)', async (refresh) => {
  const rateLimits = new RateLimitService()
  try {
    rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
    rateLimits.setInactiveCodexAccountsResolver(() => [
      { id: 'b', resolveHome: () => ({ kind: 'ready', managedHomePath: 'fixture' }) }
    ])
    const pending = Promise.withResolvers<never>()
    vi.mocked(fetchCodexRateLimits).mockReturnValueOnce(pending.promise)
    const read = rateLimits.readOtherAccounts('codex', new Set(['b']))
    await vi.waitFor(() => expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1))
    const during = refresh ? rateLimits.fetchInactiveCodexAccountsOnOpen(true) : undefined
    pending.reject(new Error('offline'))
    await read
    await (during ?? rateLimits.fetchInactiveCodexAccountsOnOpen())
    const modes = vi.mocked(fetchCodexRateLimits).mock.calls.map(([o]) => o?.backendUsageOnly)
    expect(modes).toEqual(['plain', undefined])
  } finally {
    rateLimits.stop()
  }
})

it('leaves a login that answered 429 alone and reads the next one', async () => {
  const rateLimits = new RateLimitService()
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  try {
    rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
    rateLimits.setInactiveCodexAccountsResolver(() =>
      ['b', 'c'].map((id) => ({
        id,
        readingAccount: { accountId: id, runtime: 'host', wslDistro: null },
        resolveHome: () => ({ kind: 'ready', managedHomePath: id })
      }))
    )
    const { makeReading } = await import('./automatic-switch.test-fixture')
    vi.mocked(fetchCodexRateLimits).mockImplementation(async (options) => ({
      ...makeReading('codex', options!.readingAccount!.accountId!, { updatedAt: Date.now() }),
      status: 'error',
      error: 'limited',
      usageMetadata: { failureKind: 'rate-limited' }
    }))
    for (let pass = 0; pass < 3; pass++) {
      await rateLimits.readOtherAccounts('codex', new Set(['b', 'c']))
      vi.setSystemTime(Date.now() + 5 * 60_000)
    }
    const read = vi.mocked(fetchCodexRateLimits).mock.calls.map(([o]) => o!.codexHomePath)
    expect(read).toEqual(['b', 'c'])
  } finally {
    vi.useRealTimers()
    rateLimits.stop()
  }
})

it.each([true, false])(
  'leaves the menu every Claude account (opened during %s)',
  async (during) => {
    const rateLimits = new RateLimitService()
    try {
      rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
      rateLimits.setClaudeOAuthUsageEnabledResolver(() => true)
      rateLimits.setInactiveClaudeAccountsResolver(() => [{ id: 'b' }, { id: 'c' }])
      const pending = Promise.withResolvers<never>()
      vi.mocked(fetchInactiveClaudeAccountUsage).mockReturnValueOnce(pending.promise)
      const read = rateLimits.readOtherAccounts('claude', new Set(['c']))
      await vi.waitFor(() => expect(fetchInactiveClaudeAccountUsage).toHaveBeenCalledTimes(1))
      const menu = during ? rateLimits.fetchInactiveClaudeAccountsOnOpen() : undefined
      pending.reject(new Error('offline'))
      await read
      await (menu ?? rateLimits.fetchInactiveClaudeAccountsOnOpen())
      const ids = vi.mocked(fetchInactiveClaudeAccountUsage).mock.calls.map(([a]) => a.id)
      expect(ids).toEqual(['c', 'b', 'c'])
    } finally {
      rateLimits.stop()
    }
  }
)

vi.mock('../../rate-limits/providers/antigravity/antigravity-usage-host-program', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  prepareHostAntigravityRunner: vi.fn()
}))
vi.mock(
  '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage',
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    fetchInactiveAntigravityAccountUsage: vi.fn()
  })
)

const recheckCases = [
  'room',
  'removed',
  'timeout',
  'menu',
  'terminal-menu',
  'full',
  'darwin',
  'win32',
  'old-agy'
]

it.runIf(process.platform === 'linux').each(recheckCases)(
  'rechecks blocked Antigravity backups in order before giving up (%s)',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'agy-last-check-'))
    installFakeAppEnvironment({ getPath: () => root })
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    const finish = Promise.withResolvers<void>()
    try {
      const h = await createAgyHarness(root, {
        withRateLimits: true,
        accounts: [
          storedAccount('a', SOURCE),
          storedAccount('b', DESTINATION),
          storedAccount('c', THIRD),
          storedAccount('d', FOURTH)
        ]
      })
      h.vault().accountOrder = ['a', 'c', 'b', 'd']
      const keys = ['b', 'c', 'd'].map((id) => agyCooldownKey(id, 'gemini'))
      const marks = Object.fromEntries(
        keys.map((key) => [key, NOW + DEFAULT_ACCOUNT_COOLDOWN_MS - HOUR])
      )
      h.settings().accountCooldowns = { antigravity: marks }
      h.settings().accountFallbackCooldowns = {
        antigravity: mode === 'menu' ? { [keys[1]]: marks[keys[1]] } : marks
      }
      const platform =
        mode === 'win32' ? 'win32' : mode === 'darwin' || mode === 'old-agy' ? 'darwin' : 'linux'
      const isolated = platform !== 'linux'
      let native: ReturnType<typeof nativeHarness> | undefined
      if (isolated) {
        // The platform under test cannot use the fixture host's filesystem permissions.
        native = nativeHarness(mode === 'old-agy' ? SOURCE : DESTINATION, {
          keychain: platform === 'darwin',
          ...(platform === 'darwin' ? { cdat: '1' } : {})
        })
        h.service['backend'].read = native.backend.read
        h.service['backend'].write = async (contents, expected, beforeWrite) => {
          beforeWrite?.()
          await native!.backend.write(contents, expected)
        }
        if (native.backend.readWithoutPrompt) {
          h.service['backend'].readWithoutPrompt = native.backend.readWithoutPrompt
        }
        const arch = platform === 'win32' ? 'x64' : 'arm64'
        vi.stubGlobal(
          'process',
          Object.create(process, { platform: { value: platform }, arch: { value: arch } })
        )
        await h.service.readCurrentAccount()
      }
      vi.mocked(prepareHostAntigravityRunner).mockResolvedValue({
        homePath: root,
        env: {},
        platform,
        run: vi.fn(),
        verifyVersion: async () => ({
          supported: true,
          version: mode === 'old-agy' ? '1.6.4' : '1.6.5'
        })
      })
      const seen: string[] = []
      let menu: Promise<void> | undefined
      const entered = Promise.withResolvers<void>()
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async ({ id }) => {
        seen.push(id)
        entered.resolve()
        if (mode === 'timeout') {
          await finish.promise
        }
        if ((mode === 'menu' || mode === 'terminal-menu') && id === 'c') {
          menu = h.rateLimits!.fetchInactiveAntigravityAccountsOnOpen()
        }
        if (mode === 'removed') {
          h.vault().accounts = h.vault().accounts.filter((a) => a.id !== id)
        }
        const usedPercent =
          mode === 'menu' || mode === 'full' || (mode === 'room' && id === 'c') ? 100 : 20
        const weekly = {
          id: 'gemini-weekly',
          name: 'Weekly',
          group: 'Gemini',
          usedPercent,
          resetsAt: NOW + HOUR,
          resetDescription: null,
          windowMinutes: 10080
        }
        const session = { ...weekly, id: 'gemini-5h', windowMinutes: 300 }
        return {
          kind: 'ok',
          limits: {
            provider: 'antigravity',
            updatedAt: NOW,
            status: 'ok',
            error: null,
            weekly,
            session,
            buckets: [session, weekly]
          }
        }
      })
      if (isolated) {
        await h.rateLimits!.fetchInactiveAntigravityAccountsOnOpen()
        await h.rateLimits!.fetchInactiveAntigravityAccountsOnOpen(true)
        expect(seen).toEqual([])
      }
      if (mode === 'darwin' || mode === 'win32') {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
        vi.mocked(native!.backend.read).mockClear()
        const drifted = await h.runSwitch([await h.makeCut('drifted', 'a', 'gemini-4-neon-high')])
        await h.rateLimits!['parts'].antigravity.inactive.pass
        expect(seen).toEqual([])
        expect(drifted).toMatchObject({ reread: 'no_help', reasons: [expect.anything()] })
        if (mode === 'darwin') {
          expect(native!.backend.read).not.toHaveBeenCalled()
        }
        vi.setSystemTime(NOW + 5 * 60_000 + 1_000)
        native!.setNative(SOURCE, '2')
        await h.service.readCurrentAccount()
        if (mode === 'darwin') {
          const accounts = h.vault().accounts.map(({ id, email }) => ({ id, email }))
          AGY_HOST_SELECTION.note({ selectedAccountId: 'c', accounts })
          const stop = AGY_HOST_SELECTION.track('c')
          AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
          stop()
        }
      }
      const chatCut = await h.makeCut('limit', 'a', 'gemini-4-neon-high')
      const cut =
        mode === 'terminal-menu'
          ? {
              ...chatCut,
              record: undefined,
              sourceProof: { kind: 'managed' as const, accountId: 'a' },
              launchedAccountId: 'a',
              subject: {
                kind: 'terminal' as const,
                paneKey: 'p',
                ptyId: 'q',
                model: 'gemini-4-neon-high',
                resumes: true
              }
            }
          : chatCut
      if (mode === 'timeout') {
        vi.useFakeTimers({ now: NOW })
      }
      const attempt = h.runSwitch([cut])
      await Promise.race([entered.promise, attempt])
      const pass = h.rateLimits!['parts'].antigravity.inactive.pass
      if (mode === 'timeout') {
        await vi.advanceTimersByTimeAsync(10000)
      }
      const result = await attempt
      finish.resolve()
      await pass
      await menu
      if (isolated) {
        if (mode === 'old-agy') {
          expect(seen).toEqual([])
          expect(result).toMatchObject({ reread: 'no_help' })
          return
        }
        const target = mode === 'darwin' ? 'b' : 'c'
        expect(h.vault().selectedAccountId).toBe(target)
        expect(seen).toEqual([target])
        expect(result).toMatchObject({ reread: 'helped', movedTo: `${target}@example.invalid` })
        const moved = h.vault().accounts.find((a) => a.id === target)!
        const reading = moved.usage![0]
        expect(reading.source).toBe('active')
        const old = { ...moved, usage: [{ ...reading, source: 'inactive' as const }] }
        expect(storedAntigravityReading(old, reading.target, 'darwin')).toBeNull()
        return
      }
      if (mode === 'room' || mode === 'terminal-menu') {
        expect(result).toMatchObject({
          reread: 'helped',
          movedTo: mode === 'terminal-menu' ? 'c@example.invalid' : 'b@example.invalid'
        })
      } else {
        expect(result).toMatchObject({
          reread: mode === 'timeout' ? 'timeout' : 'no_help',
          reasons: [expect.anything()]
        })
      }
      expect(seen).toEqual(
        mode === 'terminal-menu'
          ? ['c', 'a', 'b', 'd']
          : mode === 'menu' || mode === 'full'
            ? ['c', 'b', 'd']
            : mode === 'room'
              ? ['c', 'b']
              : ['c']
      )
      if (mode === 'timeout') {
        expect(h.vault().accounts.find((a) => a.id === 'c')?.usage?.[0].rateLimits.updatedAt).toBe(
          NOW
        )
      }
      expect(h.rateLimits!.readOtherAccounts('antigravity', new Set(['b']))).toBeUndefined()
    } finally {
      finish.resolve()
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      stopAgyHarnessRateLimits()
      vi.mocked(prepareHostAntigravityRunner).mockReset()
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockReset()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
