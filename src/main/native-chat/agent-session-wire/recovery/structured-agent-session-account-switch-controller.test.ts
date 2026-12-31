import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { activeCooldownKeys } from '#shared/settings/account-fallback-cooldowns'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import {
  updateSettings,
  type SettingsMutationOperations
} from '../../../persistence/applying-settings/settings-update'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from '../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import {
  usageLimitAccountSources,
  withSavedAccounts
} from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import { createAutomaticSwitchStateKey } from '../../../runtime/agent-session/usage-limits/automatic-switch'
import { noteChatUsageLimitReached } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import type * as telemetryClient from '../../../telemetry/client'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { createAccountSwitchController } from './structured-agent-session-account-switch-controller'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { UsageLimitSweepSchedule } from './structured-agent-session-usage-limit-schedule'
import { runUsageLimitContinueSweep } from './structured-agent-session-usage-limit-sweep'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

afterEach(() => {
  tracked.length = 0
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
})

it.each([
  ['claude', 'first'],
  ['claude', 'successive'],
  ['claude', 'last'],
  ['opencode2', 'first'],
  ['antigravity', 'same quota'],
  ['opencode2', 'held then failed'],
  ['antigravity', 'late notice'],
  ['antigravity', 'long schedule']
] as const)('%s switch with a resume save (%s)', async (provider, scenario) => {
  const workers = provider === 'claude' ? 10 : 1
  const ids = Array.from({ length: workers }, (_, i) => String(i))
  let now = 1_800_000_000_000
  const cut = {
    turnItemId: 'turn',
    chain: 0,
    fence: 1,
    turnEndedAt: now,
    resetsAt: now + 3_600_000
  }
  const accountHome = {
    variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'XDG_DATA_HOME',
    path: '/A'
  }
  let scheduled = provider === 'antigravity'
  let pass = 0
  const saved = new Set<string>()
  const cursor = (id: string) => {
    const changed = saved.has(id)
    if (provider !== 'antigravity') {
      return changed ? 'new' : 'old'
    }
    return JSON.stringify({
      v: 1,
      auth: 'agy-login',
      model: changed ? 'gemini-flash' : 'gemini-pro'
    })
  }
  const moved: string[] = []
  const released: string[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider: provider === 'opencode2' ? 'opencode' : provider,
    label: provider,
    after: () => 0,
    idle: () => scenario !== 'successive' || pass !== 1,
    stateKey: () => 'A',
    hasOtherAccount: () => true,
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      if (scenario !== 'successive') {
        saved.add(scenario === 'last' ? ids.at(-1)! : '0')
      }
      if (provider === 'antigravity' && !scheduled) {
        expect(cuts[0].commandsRunning).toBe(true)
      }
      const handled = cuts.filter(isCurrent)
      if (!handled.length) {
        return undefined
      }
      return commitAtCut(handled[0], async () => {
        moved.push(...handled.map((c) => c.id))
        return { ...handled[0], handled, movedTo: 'B' }
      })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter uses only the switch gates, record store and note writer in this fixture.
  const context = {
    now: () => now,
    sessions: new Set(ids),
    childWorkOpen: () => false,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    conversation: async () => ({ journal: { appendItem: async () => {} } }),
    deps: {
      adapter: { usageLimitWork: () => ({ schedule: scheduled, command: !scheduled }) },
      store: {
        hostId: 'local',
        getConversation: () => ({ currentFence: 1 }),
        isSessionTabVisible: () => true,
        getRecord: (id: string) => ({
          provider,
          location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
          lease: { runtimeFence: 1 },
          accountHome,
          launchedAccount: { fence: 1, accountHome },
          providerHandleChain: [
            {
              handle: {
                agent: provider,
                transport: provider === 'claude' ? 'claude-sdk' : 'acp',
                nativeId: id,
                resumeCursor: cursor(id)
              }
            }
          ]
        })
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => true,
        isWorkspaceAsleep: () => false,
        automaticSwitchAdapters: new Map([[provider, adapter]])
      }
    }
  } as unknown as StructuredAgentSessionMutationContext
  const controller = createAccountSwitchController(
    context,
    context,
    async () => cut,
    (id) => {
      released.push(id)
    }
  )
  const waits = () =>
    ids.map((id) => {
      controller.holdsEnd(id, cut)
      return controller.awaitSwitch(id, cut.turnItemId)
    })
  const run = async () => {
    pass++
    const sweep = controller.begin(
      () => false,
      () => true
    )!
    ids.forEach((id) => sweep.collect(id, cut))
    if (scenario === 'successive') {
      saved.add(ids[pass])
    }
    await sweep.apply()
  }
  let waiting = scenario === 'late notice' ? [] : waits()
  if (scheduled) {
    await run()
    expect(moved).toEqual([])
    if (scenario === 'late notice') {
      now += 60_000
      await run()
      waiting = waits()
      await Promise.resolve()
      expect(await Promise.race([waiting[0], 'pending'])).toBe('held')
    }
    if (scenario === 'long schedule') {
      now += 59_000
      await run()
      expect(await Promise.race([waiting[0], 'pending'])).toBe('pending')
      now += 1000
      await run()
      expect(await Promise.race([waiting[0], 'pending'])).toBe('held')
      expect(controller.wasSwitched('0', cut)).toBe(false)
      expect(moved).toEqual([])
    }
    scheduled = false
  }
  await run()
  if (scenario === 'successive') {
    expect(released).toEqual([])
    await run()
  }
  expect(moved).toEqual(ids)
  if (scenario === 'held then failed') {
    await controller.releaseSwitched('0', cut, 'blocked')
    now += 60_000
    await controller.releaseSwitched('0', cut, 'blocked')
    expect(await waiting[0]).toBe('held')
    await controller.failSwitched('0', cut, 'failed')
    expect(await controller.awaitSwitch('0', cut.turnItemId)).toBe('stays')
    expect(controller.isMoved('0', cut)).toBe(false)
    expect(released).toEqual(['0', '0'])
    return
  }
  for (const id of moved) {
    expect(controller.isSwitchedPending(id, cut)).toBe(true)
    controller.confirmContinued(id, cut)
  }
  expect(released).toEqual([])
  expect(await Promise.all(waiting)).toEqual(
    ids.map(() => (scenario === 'long schedule' || scenario === 'late notice' ? 'held' : 'moved'))
  )
})

function seedCodexAuth(root: string, id: string): string {
  const dir = join(root, 'codex-accounts', id, 'home')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.orca-managed-home'), `${id}\n`, 'utf-8')
  const jwt = (payload: object) => Buffer.from(JSON.stringify(payload)).toString('base64url')
  const idToken = [
    jwt({ alg: 'none', typ: 'JWT' }),
    jwt({
      email: `${id}@example.test`,
      'https://api.openai.com/auth': { workspace_account_id: `ws-${id}` }
    }),
    ''
  ].join('.')
  writeFileSync(
    join(dir, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: {
        account_id: `provider-${id}`,
        access_token: 'fixture-access',
        refresh_token: 'fixture-refresh',
        id_token: idToken
      }
    })
  )
  return dir
}

function createPauseSweepRig(
  provider: 'codex' | 'claude' | 'antigravity',
  runSwitch: AutomaticSwitchAdapter['switch'],
  root = '/tmp/orca-switch-pause'
) {
  let now = 1_800_000_000_000
  const baseSettings = getDefaultSettings(root)
  baseSettings.automaticAccountSwitching = true
  let codexHomeA = join(root, 'codex-a')
  if (provider === 'codex') {
    codexHomeA =
      root === '/tmp/orca-switch-pause' ? join(root, 'codex-a') : seedCodexAuth(root, 'a')
    const codexHomeB =
      root === '/tmp/orca-switch-pause' ? join(root, 'codex-b') : seedCodexAuth(root, 'b')
    baseSettings.codexManagedAccounts = [
      {
        id: 'a',
        email: 'a@example.test',
        managedHomePath: codexHomeA,
        managedHomeRuntime: 'host',
        providerAccountId: 'provider-a',
        workspaceAccountId: 'ws-a',
        workspaceLabel: null,
        createdAt: now,
        lastAuthenticatedAt: now,
        updatedAt: now
      },
      {
        id: 'b',
        email: 'b@example.test',
        managedHomePath: codexHomeB,
        managedHomeRuntime: 'host',
        providerAccountId: 'provider-b',
        workspaceAccountId: 'ws-b',
        workspaceLabel: null,
        createdAt: now,
        lastAuthenticatedAt: now,
        updatedAt: now
      }
    ]
    baseSettings.activeCodexManagedAccountId = 'a'
    baseSettings.activeCodexManagedAccountIdsByRuntime = { host: 'a', wsl: {} }
    baseSettings.codexShareHistoryAcrossAccounts = true
  } else if (provider === 'claude') {
    baseSettings.claudeManagedAccounts = [
      {
        id: 'a',
        email: 'a@example.test',
        authMethod: 'subscription-oauth',
        managedAuthPath: '',
        createdAt: now,
        lastAuthenticatedAt: now,
        updatedAt: now
      },
      {
        id: 'b',
        email: 'b@example.test',
        authMethod: 'subscription-oauth',
        managedAuthPath: '',
        createdAt: now,
        lastAuthenticatedAt: now,
        updatedAt: now
      }
    ]
    baseSettings.activeClaudeManagedAccountId = 'a'
    baseSettings.activeClaudeManagedAccountIdsByRuntime = { host: 'a', wsl: {} }
  } else {
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'a',
      accountOrder: ['a', 'b'],
      accounts: [
        { id: 'a', email: 'a@example.test', updatedAt: now },
        { id: 'b', email: 'b@example.test', updatedAt: now }
      ]
    })
  }
  const state = { settings: baseSettings, repos: [], ui: {} } as unknown as PersistedState
  const ops: SettingsMutationOperations = {
    state,
    bumpLocalWorktreeScanGeneration: () => {},
    removeRetainedBlob: () => {},
    scheduleSave: () => {},
    notifySettingsChanged: () => {}
  }
  const applySettings = (patch: Partial<GlobalSettings>) =>
    updateSettings(ops, patch, { notifyListeners: false })
  const sources = withSavedAccounts(
    usageLimitAccountSources({
      rateLimits: () => null,
      settings: () => state.settings,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: () => 1,
      claudeLaunchEnv: () => ({}),
      processEnvironment: {}
    }),
    () => state.settings.antigravityChatAuth
  )
  const stateKey = createAutomaticSwitchStateKey(() => state.settings, sources.accountWitness)
  const home =
    provider === 'codex'
      ? { variable: 'CODEX_HOME' as const, path: codexHomeA }
      : provider === 'claude'
        ? { variable: 'CLAUDE_CONFIG_DIR' as const, path: join(root, 'claude-a') }
        : { variable: 'ANTIGRAVITY_CLI_HOME' as const, path: join(root, 'agy') }
  const activeHome = () => {
    if (provider === 'codex') {
      const id = state.settings.activeCodexManagedAccountId
      const acc = state.settings.codexManagedAccounts?.find((a) => a.id === id)
      return acc ? { variable: 'CODEX_HOME' as const, path: acc.managedHomePath } : home
    }
    if (provider === 'claude') {
      const id = state.settings.activeClaudeManagedAccountId ?? 'a'
      return { variable: 'CLAUDE_CONFIG_DIR' as const, path: join(root, `claude-${id}`) }
    }
    return home
  }
  const cut = {
    turnItemId: 'turn-1',
    chain: 0,
    fence: 1,
    turnEndedAt: now,
    resetsAt: now + 3_600_000
  }
  const warnings: string[] = []
  let tries = 0
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: provider,
    after: () => automaticAccountSwitchAfter(state.settings, provider),
    idle: () => true,
    stateKey: () =>
      provider === 'antigravity'
        ? stateKey('antigravity', `:0:${AGY_HOST_SELECTION.rosterKey()}`)
        : stateKey(provider),
    cooldownKeys: (at) => activeCooldownKeys(state.settings, provider, null, at),
    hasOtherAccount: () => true,
    switch: (request) => {
      tries += 1
      return runSwitch(request)
    }
  }
  const record = {
    provider,
    location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
    lease: { runtimeFence: 1 },
    accountHome: home,
    launchedAccount: {
      fence: 1,
      route: 'managed' as const,
      accountId: 'a',
      accountHome: home
    },
    providerHandleChain: []
  }
  const hostDeps = {
    store: {
      hostId: 'local',
      getConversation: () => ({ currentFence: 1 }),
      isSessionTabVisible: () => true,
      isSessionInBackground: () => false,
      listVisibleSessionIds: () => ['s1'],
      listBackgroundSessionIds: () => [],
      listRecords: () => [record],
      getRecord: () => record
    },
    logger: {
      warn: (message: string) => {
        warnings.push(message)
      }
    },
    launchAccountHome: async () => activeHome(),
    usageLimitAutoContinue: {
      ...sources,
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      automaticSwitchAdapters: new Map([[provider, adapter]])
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides only the host slices used by switch sweeps.
  const context = {
    now: () => now,
    sessions: new Set(['s1']),
    childWorkOpen: () => false,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    conversation: async () => ({ journal: { appendItem: async () => {} } }),
    deps: hostDeps
  } as unknown as StructuredAgentSessionMutationContext
  const controller = createAccountSwitchController(
    context,
    context,
    async () => cut,
    () => {}
  )
  const holds = new UsageLimitAccountHolds(async () => false, controller.isMoved)
  const cold = {
    has: () => true,
    readUnread: async () => {},
    readForSweep: async () => cut,
    read: async () => cut,
    noteLoaded: () => {},
    retain: () => {},
    clear: () => {}
  } as unknown as UsageLimitColdCuts
  const continued: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal sweep deps matching the controller test context.
  const sweepDeps = {
    host: hostDeps,
    sessions: new Map([['s1', {}]]),
    now: () => now,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    publish: () => {},
    send: async (input: { envelope: { sessionId: string }; beforeRun?: () => Promise<void> }) => {
      await input.beforeRun?.()
      continued.push(input.envelope.sessionId)
      return { ok: true as const }
    },
    accountSwitch: controller
  } as unknown as UsageLimitSweepDeps
  const attempts = new Map()
  const restarts = new Map()
  let activeSweep: Promise<unknown> | undefined
  const schedule = new UsageLimitSweepSchedule({
    store: hostDeps.store as unknown as UsageLimitSweepDeps['host']['store'],
    cold,
    unopenedRoots: undefined,
    warn: (error) => hostDeps.logger.warn(String(error)),
    retainShown: () => {},
    isSessionCachedOrLoaded: () => true,
    sweep: (candidates, scopedIds, onSwept) => {
      const p = runUsageLimitContinueSweep({
        deps: sweepDeps,
        holds,
        cold,
        attempts,
        restarts,
        candidates,
        scopedIds,
        onSwept,
        activeCut: (_id, read) => read,
        noteLimitReached: (id, read) =>
          read && noteChatUsageLimitReached(controller.limits, id, read, sweepDeps, now - 1),
        noteLimitedCut: () => {},
        continuable: () => true,
        eligible: (_id, c): c is typeof cut => c.resetsAt !== undefined,
        publishScheduled: async () => {}
      })
      activeSweep = p
      return p
    }
  })
  const sweep = async () => {
    await schedule.tick()
    while (activeSweep) {
      const current = activeSweep
      await current
      await Promise.resolve()
      if (activeSweep === current) {
        activeSweep = undefined
      }
    }
  }
  return {
    cut,
    home,
    controller,
    warnings,
    continued,
    settings: () => state.settings,
    applySettings,
    tries: () => tries,
    now: () => now,
    advance: (ms: number) => {
      now += ms
    },
    sweep
  }
}

it('pauses failed and timed-out switches for 60s across real settings saves, settles verdicts, and continues on recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-pause-'))
  installFakeAppEnvironment({ getPath: () => root })
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  let failSelect = true
  const codex = createPauseSweepRig(
    'codex',
    (request) =>
      switchAccountAfterLimit(
        { ...request, provider: 'codex' },
        {
          lane: MANAGED_ACCOUNT_LANES.codex,
          settings: codex.settings,
          saveState: (patch) => {
            codex.applySettings(patch)
          },
          rateLimits: null,
          launchEnv: () => ({}),
          launchHome: async () => codex.home,
          transcript: async () => undefined,
          canPrepare: () => true,
          select: async (id, beforeCommit) => {
            beforeCommit(() => true)
            if (failSelect) {
              throw new Error('select failed')
            }
            codex.applySettings({
              activeCodexManagedAccountId: id,
              activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
            })
            return { activeAccountId: id }
          },
          now: codex.now
        }
      ),
    root
  )
  codex.controller.holdsEnd('s1', codex.cut)
  const verdict = codex.controller.awaitSwitch('s1', codex.cut.turnItemId)
  for (let i = 0; i < 30; i += 1) {
    if (i > 0) {
      codex.advance(10_000)
    }
    await codex.sweep()
  }
  expect(codex.tries()).toBe(5)
  expect(codex.warnings.filter((m) => m === 'automatic account switch failed')).toHaveLength(5)
  expect(await Promise.race([verdict, 'pending'])).toBe('stays')
  expect(
    tracked.filter((e) => e.event === 'automatic_account_switch_attempt').map((e) => e.props)
  ).toEqual([
    expect.objectContaining({
      provider: 'codex',
      outcome: 'failed',
      reason: 'switch_failed',
      failure_class: 'threw'
    })
  ])

  failSelect = false
  codex.advance(10_000)
  await codex.sweep()
  expect(codex.tries()).toBe(6)
  expect(codex.settings().activeCodexManagedAccountId).toBe('b')
  expect(codex.continued).toEqual(['s1'])
  expect(await codex.controller.awaitSwitch('s1', codex.cut.turnItemId)).toBe('moved')

  tracked.length = 0
  const timedOut = createPauseSweepRig('claude', async (request) => {
    timedOut.applySettings({
      accountCooldowns: { claude: { 'v1:host:a:w': timedOut.now() + 3_600_000 } }
    })
    return request.stop?.('timeout')
  })
  timedOut.controller.holdsEnd('s1', timedOut.cut)
  const timeoutVerdict = timedOut.controller.awaitSwitch('s1', timedOut.cut.turnItemId)
  for (let i = 0; i < 30; i += 1) {
    if (i > 0) {
      timedOut.advance(10_000)
    }
    await timedOut.sweep()
  }
  expect(timedOut.tries()).toBe(5)
  expect(await Promise.race([timeoutVerdict, 'pending'])).toBe('stays')
  expect(
    tracked.filter((e) => e.event === 'automatic_account_switch_attempt').map((e) => e.props)
  ).toEqual([
    expect.objectContaining({
      provider: 'claude',
      outcome: 'failed',
      reason: 'timeout'
    })
  ])

  const gaveUp = createPauseSweepRig('claude', async (request) =>
    request.stop?.('person_or_newer_work')
  )
  for (let i = 0; i < 30; i += 1) {
    if (i > 0) {
      gaveUp.advance(10_000)
    }
    await gaveUp.sweep()
  }
  expect(gaveUp.tries()).toBe(5)
})

it('retries on the next sweep after a real change during a failed try or after waiting on another switch', async () => {
  // 1. Real change during a failing try (unpause, then cleared cooldown) retries within one 10s sweep.
  let mode: 'unpause-during' | 'clear-cooldown-during' | 'idle' = 'unpause-during'
  const codex = createPauseSweepRig('codex', async () => {
    if (mode === 'unpause-during') {
      codex.applySettings({ pausedAccounts: { codex: [] } })
      mode = 'clear-cooldown-during'
      throw new Error('transient')
    }
    if (mode === 'clear-cooldown-during') {
      codex.applySettings({
        accountCooldowns: { codex: { 'v1:host:a:w': codex.now() + 3_600_000 } }
      })
      mode = 'idle'
      throw new Error('transient')
    }
    throw new Error('still failing')
  })
  codex.applySettings({
    pausedAccounts: { codex: ['b'] },
    accountCooldowns: { codex: { 'v1:host:b:w': codex.now() + 3_600_000 } }
  })
  await codex.sweep()
  expect(codex.tries()).toBe(1)
  codex.advance(10_000)
  await codex.sweep()
  expect(codex.tries()).toBe(2)
  codex.advance(10_000)
  await codex.sweep()
  expect(codex.tries()).toBe(3)
  codex.advance(10_000)
  await codex.sweep()
  expect(codex.tries()).toBe(3)

  // 2. Antigravity: accountOrder change during try breaks pause; signedOutAt/driftingAccountIds does not.
  let agyFailCount = 0
  const agy = createPauseSweepRig('antigravity', async () => {
    agyFailCount += 1
    if (agyFailCount === 1) {
      AGY_HOST_SELECTION.note({
        selectedAccountId: 'a',
        accountOrder: ['b', 'a'],
        accounts: [
          { id: 'a', email: 'a@example.test', updatedAt: agy.now() },
          { id: 'b', email: 'b@example.test', updatedAt: agy.now() }
        ]
      })
    } else {
      AGY_HOST_SELECTION.note({
        selectedAccountId: 'a',
        accountOrder: ['b', 'a'],
        driftingAccountIds: ['a'],
        accounts: [
          { id: 'a', email: 'a@example.test', updatedAt: agy.now() - 10_000 },
          { id: 'b', email: 'b@example.test', updatedAt: agy.now() - 10_000 }
        ]
      })
    }
    throw new Error('agy write refused')
  })
  await agy.sweep()
  expect(agy.tries()).toBe(1)
  agy.advance(10_000)
  await agy.sweep()
  expect(agy.tries()).toBe(2)
  agy.advance(10_000)
  await agy.sweep()
  expect(agy.tries()).toBe(2)

  // 3. A chat that only waited for another switch is not held for 60s or 300s.
  let waiting = true
  const waiter = createPauseSweepRig('codex', async (request) => {
    if (waiting) {
      waiting = false
      waiter.applySettings({
        accountCooldowns: { codex: { 'v1:host:a:w': waiter.now() + 3_600_000 } }
      })
      return request.stop?.('waiting')
    }
    waiter.applySettings({
      activeCodexManagedAccountId: 'b',
      activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} }
    })
    return { ...request.cuts[0], handled: request.cuts, movedTo: 'b' }
  })
  await waiter.sweep()
  expect(waiter.tries()).toBe(1)
  waiter.advance(10_000)
  await waiter.sweep()
  expect(waiter.tries()).toBe(2)
  expect(waiter.continued).toEqual(['s1'])
  expect(await waiter.controller.awaitSwitch('s1', waiter.cut.turnItemId)).toBe('moved')
})
