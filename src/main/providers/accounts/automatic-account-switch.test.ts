import { createClaudeAutomaticTerminalAdapter } from '../../runtime/session-lifecycle/projection/automatic-terminal-adapters'
import {
  recordFreshLaunch,
  recordReattachedLaunch
} from '../../runtime/terminal/launch/launch-evidence'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { makeMoverTestDouble } from '../../runtime/terminal/recovery/terminal-usage-limit-gate.test-fixture'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  PANE_KEY
} from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { resolveStructuredCodexAccountHomePath } from '../../runtime/agent-session/environment/structured-agent-account-home'
import { eligibleAccountSwitchCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-switch-eligibility'
import { usageLimitAccountSources } from '../../runtime/agent-session/installation/usage-limit-account-usage'
import { structuredAgentSettingsEnv } from '../../runtime/agent-session/environment/structured-agent-launch-env'
import { classifyPreparedCodexLaunchAccount } from '../../codex/structured/launch/codex-structured-launch-account'
import * as telemetry from '../../telemetry/client'
import { AutomaticSwitchLimitReachedDeduper } from '../../telemetry/automatic-account-switch-limit-telemetry'
import { AutomaticSwitchContinuationTracker } from '../../telemetry/automatic-account-switch-telemetry'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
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

function accountSources(t: Awaited<ReturnType<typeof startLateChat>>) {
  return usageLimitAccountSources({
    settings: t.settings,
    rateLimits: () => t.rateLimits,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: (settings) => structuredAgentSettingsEnv('claude', settings)
  })
}

it.each([
  ['claude', 'folder'],
  ['claude', 'token'],
  ['claude', 'gateway'],
  ['claude', 'cleared'],
  ['claude', 'shared'],
  ['codex', 'folder'],
  ['codex', 'shared']
] as const)(
  'switches and charges the host only for a copy using its login (%s, %s)',
  async (provider, kind) => {
    const t = await startLateChat(provider, ['a', 'b'], 'a', {})
    t.readInactive('b', 5, UNTIL)
    const agentCopy = `${provider}.work`
    const home = t.launchHome()
    const path = join(home.path, 'work')
    const envs: Record<string, Record<string, string>> = {
      folder: { [home.variable]: path },
      token: { CLAUDE_CODE_OAUTH_TOKEN: 'fixture' },
      gateway: { ANTHROPIC_BASE_URL: 'https://gateway.example' },
      shared: provider === 'codex' ? { CODEX_HOME: path } : { CLAUDE_CODE_USE_VERTEX: '0' }
    }
    const env = envs[kind]
    t.updateSettings({ agentCopies: [{ id: agentCopy, name: 'Work', agent: provider, env }] })
    const ownFolder = kind !== 'gateway' && kind !== 'shared'
    const accountHome =
      provider === 'codex'
        ? {
            ...home,
            path: await resolveStructuredCodexAccountHomePath({
              launchEnv: env,
              resolveLaunchHome: kind === 'shared' ? () => home.path : null
            })
          }
        : ownFolder
          ? { ...home, path }
          : home
    t.lookup.mockResolvedValue(accountHome)
    const launch =
      provider === 'codex'
        ? classifyPreparedCodexLaunchAccount(accountHome, 'a', t.settings())
        : ownFolder
          ? { route: 'system' as const, ...(kind === 'cleared' ? { copyHome: true as const } : {}) }
          : { route: 'managed' as const, accountId: 'a' }
    const record = agentSessionRecordFixture({
      sessionId: SESSION,
      provider,
      agentCopy,
      accountHome,
      launchedAccount: { fence: 1, accountHome, ...launch }
    })
    const { store, usageLimitAutoContinue } = t.host.deps
    vi.spyOn(store, 'getRecord').mockReturnValue(record)
    const auto = { ...usageLimitAutoContinue!, ...accountSources(t) }
    const cut = eligibleAccountSwitchCut(
      { ...t.host.deps, usageLimitAutoContinue: auto },
      SESSION,
      { chain: 0, fence: 1, turnItemId: 'turn', turnEndedAt: NOW + 10, resetsAt: NOW + HOUR },
      true,
      () => false
    )
    if (cut) {
      await t.adapter.switch({
        provider,
        hostId: store.hostId,
        cuts: [cut],
        isCurrent: () => true,
        commitAtCut: (_, run) => run()
      })
    }
    expect({ active: t.active(), cooldowns: t.marks() }).toEqual(
      kind === 'shared'
        ? { active: 'b', cooldowns: { 'v1:m:a:all': NOW + HOUR } }
        : { active: 'a', cooldowns: {} }
    )
  }
)

it.each(
  ['token', 'gateway', 'shared', 'standard'].flatMap((kind) => [
    { kind, launch: 'fresh' },
    { kind, launch: 'reattached' }
  ])
)(
  'only charges the host for a Claude terminal using its login ($kind, $launch)',
  async ({ kind, launch }) => {
    const t = await startLateChat('claude', ['a', 'b'], 'a', {})
    t.readInactive('b', 5, UNTIL)
    const home = t.launchHome().path
    t.updateSettings({
      claudeManagedAccounts: t
        .settings()
        .claudeManagedAccounts.map((a) => (a.id === 'a' ? { ...a, managedAuthPath: home } : a))
    })
    const pty = makePty()
    const envs: Record<string, Record<string, string>> = {
      token: { CLAUDE_CODE_OAUTH_TOKEN: 'fixture' },
      gateway: { ANTHROPIC_BASE_URL: 'https://gateway.example' }
    }
    const config = {
      agentCopy: kind === 'standard' ? undefined : 'claude.work',
      agentArgs: '',
      agentEnv: envs[kind] ?? {}
    }
    if (launch === 'reattached') {
      // Hydration replays the limit before the foreground check settles.
      pty.incarnationId = 'surviving-process'
      recordReattachedLaunch(pty, pty.incarnationId, {
        launchToken: 'launch',
        launchConfig: config
      })
    } else {
      recordFreshLaunch(pty, { agent: 'claude', token: 'launch', config })
    }
    const dir = kind === 'token' ? '/homes/default/.claude' : home
    const session = {
      key: 'session_id' as const,
      id: 'session',
      transcriptPath: join(dir, 'projects', 'work', 'session.jsonl')
    }
    const row = makeRow({ receivedAt: NOW, stateStartedAt: NOW, providerSession: session })
    row.mainAgent!.stateStartedAt = NOW
    t.adapter.terminal = createClaudeAutomaticTerminalAdapter(
      makeMockRuntime(pty, {
        store: () => ({ getSettings: t.settings, updateSettings: t.updateSettings }),
        accounts: {
          getClaudeAccountsSnapshot: () => ({ accounts: [], activeAccountId: t.active() })
        },
        claudePaneOf: () => ({ pty, session }),
        getAgentStatusRowsForPane: () => [row]
      })
    )
    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      phaseOf: () => 'done',
      now: t.now,
      adapters: () => new Map([['claude', t.adapter]]),
      paneMover: () => makeMoverTestDouble(async () => ({ moved: false, reason: 'busy' })),
      hostLaunchHome: async () => t.launchHome(),
      readHookRow: () => row,
      readCooldowns: t.marks
    })
    if (launch === 'reattached') {
      trigger.reconcileHydratedPane(PANE_KEY)
    } else {
      trigger.observe(movedToDone({ at: NOW }))
    }
    await trigger.awaitLimitSwitch(PANE_KEY, NOW)
    expect({ selected: t.active(), cooldowns: Object.keys(t.marks() ?? {}) }).toEqual(
      kind === 'standard' || kind === 'shared'
        ? { selected: 'b', cooldowns: ['v1:m:a:all'] }
        : { selected: 'a', cooldowns: [] }
    )
  }
)

it.each(['folder', 'gateway', 'shared', 'standard'])(
  'only clears a guessed cooldown after a turn on that login (%s)',
  async (kind) => {
    const system = kind === 'folder' || kind === 'standard'
    const key = system ? 'v1:s:all' : 'v1:m:a:all'
    const guess = { [key]: NOW + 5 * HOUR }
    const t = await startLateChat('claude', ['a', 'b'], 'a', guess)
    const agentCopy = kind === 'standard' ? undefined : 'claude.work'
    t.updateSettings({
      accountFallbackCooldowns: { claude: guess },
      agentCopies: [
        {
          id: 'claude.work',
          name: 'Work',
          agent: 'claude',
          env: kind === 'gateway' ? { ANTHROPIC_BASE_URL: 'https://gateway.example' } : {}
        }
      ]
    })
    const accountHome = t.launchHome()
    const record = agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'claude',
      agentCopy,
      accountHome,
      launchedAccount: {
        fence: 1,
        accountHome,
        ...(system ? { route: 'system' as const } : { route: 'managed' as const, accountId: 'a' }),
        ...(kind === 'folder' ? { copyHome: true as const } : {})
      }
    })
    t.host.deps.usageLimitAutoContinue!.noteTurnSucceeded!(record, t.now())
    const expected = kind === 'folder' || kind === 'gateway' ? NOW + 5 * HOUR : undefined
    expect(t.marks()?.[key]).toBe(expected)
    expect(t.settings().accountFallbackCooldowns?.claude?.[key]).toBe(expected)
  }
)

it.each(['folder', 'gateway', 'standard'])(
  'applies an early System Default refill only to its own chat (%s)',
  async (kind) => {
    const t = await startLateChat('claude', ['a', 'b'], 'a', {})
    const now = t.now()
    const agentCopy = kind === 'standard' ? undefined : 'claude.work'
    const accountHome = { ...t.launchHome(), path: join(t.launchHome().path, kind) }
    t.updateSettings({
      automaticAccountSwitchHandledCuts: { claude: [`renewed:${now}:v1:s:all:${UNTIL}`] },
      agentCopies: [
        {
          id: 'claude.work',
          name: 'Work',
          agent: 'claude',
          env: kind === 'gateway' ? { ANTHROPIC_BASE_URL: 'https://gateway.example' } : {}
        }
      ]
    })
    const record = agentSessionRecordFixture({
      sessionId: SESSION,
      provider: 'claude',
      agentCopy,
      accountHome,
      launchedAccount: {
        fence: 1,
        accountHome,
        route: 'system',
        ...(kind === 'folder' ? { copyHome: true as const } : {})
      }
    })
    const cut = { chain: 0, fence: 1, turnItemId: 'turn', turnEndedAt: NOW, resetsAt: UNTIL }
    const holds = new UsageLimitAccountHolds()
    holds.beginPass(now)
    await holds.attribute(
      SESSION,
      {
        store: { getRecord: () => record },
        launchAccountHome: async () => accountHome,
        usageLimitAutoContinue: { ...t.host.deps.usageLimitAutoContinue!, ...accountSources(t) }
      },
      cut,
      now
    )
    expect(holds.verdict(SESSION, cut, now).resetsAt).toBe(kind === 'standard' ? now : UNTIL)
  }
)

it.each(['claude', 'codex'] as const)(
  'leaves the selected account’s reset behind when moving to a %s copy’s own folder',
  async (provider) => {
    const t = await startLateChat(provider, ['a', 'b'], 'a', {})
    t.readLive(100, UNTIL)
    const now = t.now()
    expect(t.targetHold(undefined, undefined, now)).toBe(UNTIL)
    const agentCopy = `${provider}.work`
    const accountHome = t.launchHome()
    const destination = { ...accountHome, path: join(accountHome.path, 'work') }
    const env = { [accountHome.variable]: destination.path }
    t.updateSettings({ agentCopies: [{ id: agentCopy, name: 'Work', agent: provider, env }] })
    const record = agentSessionRecordFixture({
      sessionId: SESSION,
      provider,
      agentCopy,
      accountHome,
      launchedAccount: { fence: 1, accountHome, route: 'managed', accountId: 'a' }
    })
    const cut = { chain: 0, fence: 1, turnItemId: 'turn', turnEndedAt: NOW, resetsAt: UNTIL }
    const holds = new UsageLimitAccountHolds()
    holds.beginPass(now)
    await holds.attribute(
      SESSION,
      {
        store: { getRecord: () => record },
        launchAccountHome: async () => destination,
        usageLimitAutoContinue: { ...t.host.deps.usageLimitAutoContinue!, ...accountSources(t) }
      },
      cut,
      now
    )
    expect(holds.movesAccount(SESSION, cut)).toBe(true)
    expect(holds.verdict(SESSION, cut, now).resetsAt).toBe(now)
    expect(holds.movedAndDue(SESSION, cut, now)).toBe(true)
  }
)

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
