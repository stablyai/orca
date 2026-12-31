import { agyCooldownKey } from '../../antigravity/accounts/agy-quota-group'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '#shared/settings/account-fallback-cooldowns'
import { prepareHostAntigravityRunner } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { fetchInactiveAntigravityAccountUsage } from '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import * as telemetry from '../../telemetry/client'
import { AutomaticSwitchLimitReachedDeduper } from '../../telemetry/automatic-account-switch-limit-telemetry'
import { AutomaticSwitchContinuationTracker } from '../../telemetry/automatic-account-switch-telemetry'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { fetchInactiveClaudeAccountUsage } from '../../rate-limits/providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../../rate-limits/providers/codex/codex-fetcher'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit,
  type AutomaticAccountSwitchCut
} from './automatic-account-switch'
import {
  createAgyHarness,
  storedAccount,
  SOURCE,
  THIRD,
  FOURTH,
  DESTINATION,
  stopAgyHarnessRateLimits
} from './automatic-antigravity-account-switch.test-fixture'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'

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

const UNTIL = NOW + 24 * HOUR

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.mocked(fetchCodexRateLimits).mockReset()
  vi.mocked(fetchInactiveClaudeAccountUsage).mockReset()
  installClaudeProfileRouter(undefined)
})

async function startLateChat(...args: Parameters<typeof createRenewalRig>) {
  const rig = await createRenewalRig(...args)
  onTestFinished(() => rig.dispose())
  return rig
}

it('reports the current reset after the selected account runs out during a long hold', async () => {
  const t = await startLateChat('codex', ['a', 'b'], 'a', {})
  const root = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
  const limit = t.host.usageLimitContinue
  t.readInactive('b', 5, UNTIL)
  t.enable()
  t.setOpenWork(() => true)
  await t.stop(SESSION, NOW + 3 * HOUR, NOW)
  await t.sweep()
  await eventually(() => expect(t.active()).toBe('b'))
  await t.sweep()
  t.setClock(NOW + 75_000)
  await t.sweep()
  expect(await limit.noticeAt(SESSION, root)).toBe('held')
  t.readLive(100, NOW + 5 * HOUR)
  t.setOpenWork(() => false)
  t.setClock(t.now() + 10_000)
  await t.sweep()
  expect(t.sends()).toBe(0)
  const app = await t.host.readUsageLimitContinue(SESSION)
  expect(app?.state).toBe('scheduled')
  expect(await limit.noticeAt(SESSION, root)).toBe(
    app?.switchResetAt ?? app?.continueAt ?? app?.resetsAt
  )
})

it.each(['claude', 'codex'] as const)(
  'continues a late %s stop once past a spent selection',
  async (provider) => {
    const t = await startLateChat(provider, ['a', 'b', 'c'], 'b', {})
    const thread = t.thread()
    t.readLive(100, UNTIL)
    t.readInactive('c', 5, UNTIL)
    await t.stop(SESSION, NOW + HOUR, NOW + 10)
    t.enable()
    await t.sweep()
    await eventually(() => expect(t.sends()).toBe(1))
    await t.sweep()
    expect(t.moves).toEqual(['c'])
    expect(t.thread()).toBe(thread)
    expect(t.sends()).toBe(1)
    expect(t.marks()).toEqual({ 'v1:m:a:all': NOW + HOUR })
  }
)

it('rechecks a late limit when the old process retires during selection', async () => {
  const t = await startLateChat('claude', ['a', 'b', 'c'], 'b', { 'v1:m:b:all': UNTIL })
  await t.select('b', () => {})
  const before = t.record().lease.runtimeFence
  await t.stop(SESSION, NOW + HOUR, NOW)
  t.lookup.mockImplementationOnce(() =>
    t.host.releaseOffAccount(SESSION, () => true).then(t.launchHome)
  )
  t.enable()
  await t.sweep()
  expect(t.record().lease.runtimeFence).not.toBe(before)
  await t.sweep()
  expect(t.moves).toEqual(['b', 'c'])
  await eventually(() => expect(t.sends()).toBe(1))
})

it('moves the selected chat even when its backup cannot serve a late follower’s model', async () => {
  const t = await startLateChat('claude', ['a', 'b', 'c'], 'b', { 'v1:m:c:c.fableWeekly': UNTIL })
  await t.attachOn('session-b', 'b')
  const { store } = t.host.deps
  const read = store.getRecord.bind(store)
  vi.spyOn(store, 'getRecord').mockImplementation((id) => {
    const record = read(id)
    const model = id === SESSION ? 'claude-fable-5' : 'claude-sonnet-5'
    return record && { ...record, options: { ...record.options, model } }
  })
  t.readLive(100, UNTIL)
  t.readInactive('c', 5, UNTIL)
  await t.stop(SESSION, NOW + HOUR, NOW + 10)
  await t.stop('session-b', UNTIL, NOW + 20, true)
  t.enable()
  await t.sweep()
  expect(t.moves).toEqual(['c'])
  await eventually(() => expect(t.sends('session-b')).toBe(1))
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

it.each(['claude', 'codex', 'antigravity'] as const)(
  'reports a late %s move and start after the source reset',
  (provider) => {
    const track = vi.spyOn(telemetry, 'track').mockReturnValue(true)
    const limits = new AutomaticSwitchLimitReachedDeduper()
    const now = () => NOW + 2 * HOUR
    const starts = new AutomaticSwitchContinuationTracker(now)
    const c = makeCut('/a', 'late', NOW)
    c.record = agentSessionRecordFixture({ sessionId: c.id, provider })
    c.spentHost = () => false
    const key = `chat:${c.id}:${c.cut.turnItemId}`
    limits.emitOnce(key, {
      provider,
      runtime: 'local',
      surface: 'chat',
      switchingOn: () => true,
      resetAt: c.cut.resetsAt
    })
    limits.batch(undefined, undefined, false, now)(c, true, key)
    starts.noteMoved(key, c, undefined)
    starts.emit(key, 'turn_started', false)
    expect(track.mock.calls).toEqual([
      ['automatic_account_switch_limit_reached', expect.objectContaining({ provider })],
      ['automatic_account_switch_attempt', expect.objectContaining({ provider, outcome: 'moved' })],
      [
        'automatic_account_switch_continued',
        expect.objectContaining({ provider, result: 'turn_started' })
      ]
    ])
  }
)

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

async function setupAgyChatSwitchTest() {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  const root = mkdtempSync(join(tmpdir(), 'orca-agy-chat-stall-'))
  installFakeAppEnvironment({ getPath: () => root })
  onTestFinished(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    stopAgyHarnessRateLimits()
    rmSync(root, { recursive: true, force: true })
  })
  const h = await createAgyHarness(root, { now: () => Date.now() })
  await h.service.automaticSelectionBlock()
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  return { h, root }
}

it('keeps an Antigravity chat busy during a 17 s stalled read and moves to B on retry', async () => {
  const { h } = await setupAgyChatSwitchTest()
  const cut = await h.makeCut('chat-stalled-17s', 'a', 'gemini-4-neon-high')
  const [readStarted, releaseRead] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const stalledRead = h.service.runPromptFreeUsageOp(async () => {
    readStarted.resolve()
    await releaseRead.promise
  })
  await readStarted.promise

  let firstSettledAt = -1
  const firstPromise = h.runSwitch([cut], Date.now()).then((result) => {
    firstSettledAt = Date.now() - NOW
    return result
  })
  await vi.advanceTimersByTimeAsync(10_000)
  const secondPromise = h.runSwitch([cut], Date.now())
  await vi.advanceTimersByTimeAsync(7_000)
  releaseRead.resolve()
  await stalledRead
  await vi.advanceTimersByTimeAsync(3_000)
  const [first, second] = await Promise.all([firstPromise, secondPromise])
  const third = await h.runSwitch([cut], Date.now())

  expect(firstSettledAt).toBe(0)
  expect(first).toEqual({ reasons: [], deferred: [cut] })
  expect(second).toEqual({ reasons: [], deferred: [cut] })
  expect(h.stops).toEqual([])
  expect(third).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('b')
  expect(await h.tokenContents()).toBe(DESTINATION)
})

it('does not make a person wait on their own chat message behind a mid-switch stalled read', async () => {
  const { h } = await setupAgyChatSwitchTest()
  const cut = await h.makeCut('chat-person-wait', 'a', 'gemini-4-neon-high')
  let chatQueue = Promise.resolve()
  const inChatQueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chatQueue.then(fn, fn)
    chatQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  let stalledRead: Promise<unknown> | undefined
  let personMsg: Promise<number> | undefined
  const releaseRead = Promise.withResolvers<void>()
  const switching = h.switchRequest(
    {
      provider: 'antigravity',
      hostId: 'local',
      cuts: [cut],
      isCurrent: () => true,
      stop: (reason) => {
        h.stops.push(reason)
      },
      commitAtCut: (_trigger, run) =>
        inChatQueue(async () => {
          const readStarted = Promise.withResolvers<void>()
          stalledRead = h.service.runPromptFreeUsageOp(async () => {
            readStarted.resolve()
            await releaseRead.promise
          })
          await readStarted.promise
          const sentAt = Date.now()
          personMsg = inChatQueue(async () => Date.now() - sentAt)
          return run()
        })
    },
    Date.now()
  )

  await vi.advanceTimersByTimeAsync(6_000)
  releaseRead.resolve()
  const [result, waitMs] = await Promise.all([switching, personMsg!])
  await stalledRead

  expect(waitMs).toBe(0)
  expect(result).toEqual({ reasons: [], deferred: [cut] })
  expect(h.stops).toEqual(['could-not-check'])
  expect(h.vault().selectedAccountId).toBe('a')

  await vi.advanceTimersByTimeAsync(4_000)
  expect(await h.runSwitch([cut], Date.now())).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('b')
})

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

it
  .runIf(process.platform === 'linux')
  .each(['room', 'removed', 'timeout', 'terminal-timeout', 'menu', 'terminal-menu', 'full'])(
  'rechecks blocked Antigravity backups in order before giving up (%s)',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'agy-last-check-'))
    installFakeAppEnvironment({ getPath: () => root })
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    const timeout = mode.endsWith('timeout')
    const finish = Promise.withResolvers<void>()
    try {
      const h = await createAgyHarness(root, {
        withRateLimits: true,
        now: timeout ? () => Math.min(Date.now(), NOW + 14_999) : undefined,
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
      vi.mocked(prepareHostAntigravityRunner).mockResolvedValue({
        homePath: root,
        env: {},
        platform: 'linux',
        run: vi.fn(),
        verifyVersion: async () => ({ supported: true, version: '1.6.5' })
      })
      const seen: string[] = []
      let menu: Promise<void> | undefined
      const entered = Promise.withResolvers<void>()
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockImplementation(async ({ id }) => {
        seen.push(id)
        entered.resolve()
        if (timeout) {
          await h.service.runPromptFreeUsageOp(() => finish.promise)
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
      const chatCut = await h.makeCut('limit', 'a', 'gemini-4-neon-high')
      const cut = mode.startsWith('terminal-')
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
      if (timeout) {
        vi.useFakeTimers({ now: NOW })
      }
      const attempt = h.runSwitch([cut])
      await Promise.race([entered.promise, attempt])
      const pass = h.rateLimits!['parts'].antigravity.inactive.pass
      if (timeout) {
        await vi.advanceTimersByTimeAsync(15_000)
      }
      const result = await attempt
      finish.resolve()
      await pass
      await menu
      if (mode === 'room' || mode === 'terminal-menu') {
        expect(result).toMatchObject({
          reread: 'helped',
          movedTo: mode === 'terminal-menu' ? 'c@example.invalid' : 'b@example.invalid'
        })
      } else {
        expect(result).toMatchObject({
          reread: timeout ? 'timeout' : 'no_help',
          reasons: [timeout ? { reason: 'all-cooling-down' } : expect.anything()]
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
      if (timeout) {
        expect(h.vault().accounts.find((a) => a.id === 'c')?.usage?.[0].rateLimits.updatedAt).toBe(
          NOW
        )
      }
      expect(h.rateLimits!.readOtherAccounts('antigravity', new Set(['b']))).toBeUndefined()
    } finally {
      finish.resolve()
      vi.unstubAllEnvs()
      stopAgyHarnessRateLimits()
      vi.mocked(prepareHostAntigravityRunner).mockReset()
      vi.mocked(fetchInactiveAntigravityAccountUsage).mockReset()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
