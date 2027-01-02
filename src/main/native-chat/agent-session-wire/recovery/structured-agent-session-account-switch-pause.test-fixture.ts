import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { activeCooldownKeys } from '#shared/settings/account-fallback-cooldowns'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { updateSettings } from '../../../persistence/applying-settings/settings-update'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import {
  createHostAutomaticSwitchAdapters,
  type HostAutomaticSwitchAdapterDeps
} from '../../../runtime/agent-session/installation/automatic-switch-host-adapters'
import {
  usageLimitAccountSources,
  withSavedAccounts,
  type usageLimitAutoContinueSwitchDeps
} from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import { createAutomaticSwitchStateKey } from '../../../runtime/agent-session/usage-limits/automatic-switch'
import { noteChatUsageLimitReached } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { createAccountSwitchController } from './structured-agent-session-account-switch-controller'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { UsageLimitSweepSchedule } from './structured-agent-session-usage-limit-schedule'
import { runUsageLimitContinueSweep } from './structured-agent-session-usage-limit-sweep'

const DEFAULT_ROOT = '/tmp/orca-switch-pause'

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

export type PauseSweepRigOptions = {
  root?: string
  now?: number
  home?: AgentSessionAccountHome
  accountId?: string
  turnItemId?: string
  providerHandleChain?: readonly unknown[]
  skipDefaultAgyNote?: boolean
  idle?: () => boolean
  noteLimitReached?: boolean
  shellEnvironmentRevision?: () => number
  earliestSwitchResetAt?: ReturnType<
    typeof usageLimitAutoContinueSwitchDeps
  >['earliestSwitchResetAt']
}

export async function runSweeps(
  rig: { advance: (ms: number) => void; sweep: () => Promise<void> },
  count: number,
  stepMs = 10_000
) {
  for (let i = 0; i < count; i += 1) {
    if (i > 0) {
      rig.advance(stepMs)
    }
    await rig.sweep()
  }
}

export function createPauseSweepRig(
  provider: 'codex' | 'claude' | 'antigravity',
  runSwitch: AutomaticSwitchAdapter['switch'],
  options: PauseSweepRigOptions = {}
) {
  const root = options.root ?? DEFAULT_ROOT
  let now = options.now ?? 1_800_000_000_000
  const state = getDefaultPersistedState(root)
  const baseSettings = state.settings
  baseSettings.automaticAccountSwitching = true
  let codexHomeA = join(root, 'codex-a')
  if (provider === 'codex') {
    const homeOf = (id: string) =>
      root === DEFAULT_ROOT ? join(root, `codex-${id}`) : seedCodexAuth(root, id)
    codexHomeA = homeOf('a')
    baseSettings.codexManagedAccounts = ['a', 'b'].map((id) => ({
      id,
      email: `${id}@example.test`,
      managedHomePath: id === 'a' ? codexHomeA : homeOf(id),
      managedHomeRuntime: 'host' as const,
      providerAccountId: `provider-${id}`,
      workspaceAccountId: `ws-${id}`,
      workspaceLabel: null,
      createdAt: now,
      lastAuthenticatedAt: now,
      updatedAt: now
    }))
    baseSettings.activeCodexManagedAccountId = 'a'
    baseSettings.activeCodexManagedAccountIdsByRuntime = { host: 'a', wsl: {} }
    baseSettings.codexShareHistoryAcrossAccounts = true
  } else if (provider === 'claude') {
    baseSettings.claudeManagedAccounts = ['a', 'b'].map((id) => ({
      id,
      email: `${id}@example.test`,
      authMethod: 'subscription-oauth' as const,
      managedAuthPath: '',
      createdAt: now,
      lastAuthenticatedAt: now,
      updatedAt: now
    }))
    baseSettings.activeClaudeManagedAccountId = 'a'
    baseSettings.activeClaudeManagedAccountIdsByRuntime = { host: 'a', wsl: {} }
  } else if (!options.skipDefaultAgyNote) {
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'a',
      accountOrder: ['a', 'b'],
      accounts: ['a', 'b'].map((id) => ({ id, email: `${id}@example.test`, updatedAt: now }))
    })
  }
  const applySettings = (patch: Partial<GlobalSettings>) =>
    updateSettings(
      {
        state,
        bumpLocalWorktreeScanGeneration: () => {},
        removeRetainedBlob: () => {},
        scheduleSave: () => {},
        notifySettingsChanged: () => {}
      },
      patch,
      { notifyListeners: false }
    )
  const sources = withSavedAccounts(
    usageLimitAccountSources({
      rateLimits: () => null,
      settings: () => state.settings,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: options.shellEnvironmentRevision ?? (() => 1),
      claudeLaunchEnv: () => ({}),
      processEnvironment: {}
    }),
    () => state.settings.antigravityChatAuth
  )
  const stateKey = createAutomaticSwitchStateKey(() => state.settings, sources.accountWitness)
  const home: AgentSessionAccountHome =
    options.home ??
    (provider === 'codex'
      ? { variable: 'CODEX_HOME', path: codexHomeA }
      : provider === 'claude'
        ? { variable: 'CLAUDE_CONFIG_DIR', path: join(root, 'claude-a') }
        : { variable: 'ANTIGRAVITY_CLI_HOME', path: join(root, 'agy') })
  const activeHome = (): AgentSessionAccountHome => {
    if (provider === 'codex') {
      const acc = state.settings.codexManagedAccounts?.find(
        (a) => a.id === state.settings.activeCodexManagedAccountId
      )
      return acc ? { variable: 'CODEX_HOME', path: acc.managedHomePath } : home
    }
    return provider === 'claude'
      ? state.settings.activeClaudeManagedAccountId === (options.accountId ?? 'a')
        ? home
        : {
            variable: 'CLAUDE_CONFIG_DIR',
            path: join(root, `claude-${state.settings.activeClaudeManagedAccountId ?? 'a'}`)
          }
      : home
  }
  const cut = {
    turnItemId: options.turnItemId ?? 'turn-1',
    chain: 0,
    fence: 1,
    turnEndedAt: now,
    resetsAt: now + 3_600_000
  }
  const warnings: string[] = []
  let tries = 0
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: provider === 'antigravity' ? 'Antigravity' : provider,
    after: () => automaticAccountSwitchAfter(state.settings, provider),
    idle: () => options.idle?.() ?? true,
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
      accountId: options.accountId ?? 'a',
      accountHome: home
    },
    providerHandleChain: options.providerHandleChain ?? []
  }
  const logger = {
    warn: (message: string) => void warnings.push(message),
    error: () => {}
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
    logger,
    launchAccountHome: async () => activeHome(),
    usageLimitAutoContinue: {
      ...sources,
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      ...(options.earliestSwitchResetAt
        ? { earliestSwitchResetAt: options.earliestSwitchResetAt }
        : {}),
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
  const sessions = new Map([['s1', {}]])
  const cold = new UsageLimitColdCuts({
    sessions,
    readSavedCut: async () => cut,
    readLoadedCut: async () => cut,
    logger,
    now: () => now,
    switchReset: (_id, read) => read
  })
  const continued: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal sweep deps matching the controller test context.
  const sweepDeps = {
    host: hostDeps,
    sessions,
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
  const [attempts, restarts] = [new Map(), new Map()]
  let activeSweep: Promise<unknown> | undefined
  const schedule = new UsageLimitSweepSchedule({
    store: sweepDeps.host.store,
    cold,
    unopenedRoots: undefined,
    warn: (error) => hostDeps.logger.warn(String(error)),
    retainShown: () => {},
    isSessionCachedOrLoaded: () => true,
    sweep: (candidates, scopedIds, onSwept) =>
      (activeSweep = runUsageLimitContinueSweep({
        deps: sweepDeps,
        holds,
        cold,
        attempts,
        restarts,
        candidates,
        scopedIds,
        onSwept,
        activeCut: (_id, read) => read,
        noteLimitReached:
          options.noteLimitReached === false
            ? undefined
            : (id, read) =>
                read &&
                noteChatUsageLimitReached(
                  controller.limits,
                  id,
                  read,
                  sweepDeps,
                  cut.turnEndedAt - 1
                ),
        noteLimitedCut: () => {},
        continuable: () => true,
        eligible: (_id, c): c is typeof cut => c.resetsAt !== undefined,
        publishScheduled: async () => {}
      }))
  })
  return {
    cut,
    home,
    stateKey,
    controller,
    warnings,
    continued,
    settings: () => state.settings,
    applySettings,
    tries: () => tries,
    now: () => now,
    advance: (ms: number) => void (now += ms),
    sweep: async () => {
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
  }
}

export function createCodexHostSwitchAdapter(
  rig: ReturnType<typeof createPauseSweepRig>,
  root: string,
  hostSelection: Pick<
    NonNullable<ReturnType<HostAutomaticSwitchAdapterDeps['hostAccountSelection']>>,
    'accountMutationIdle' | 'markAccountSignedOut' | 'selectHostAccountIfIdle'
  >
) {
  type HostAccountSelectionService = NonNullable<
    ReturnType<HostAutomaticSwitchAdapterDeps['hostAccountSelection']>
  >
  const terminalRuntime: HostAutomaticSwitchAdapterDeps['terminalRuntime'] = {
    ptysById: new Map(),
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 0,
    agyTerminalNotes: new Map(),
    agyPanePlans: async () => {},
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: { getClaudeAccountsSnapshot: () => ({ accounts: [], activeAccountId: null }) },
    store: () => undefined,
    isReattachedPty: () => false,
    paneOfPty: () => ({ paneKey: null }),
    listClaudePanes: () => [],
    snapshotAgyHostPtys: () => [],
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [],
    agyTerminalOf: () => null,
    agyInFront: async () => false,
    forgetAgyInvocation: () => {},
    codexPaneAccount: () => null,
    persistedPaneAccounts: {
      match: () => ({ matched: false, hasRecord: false }),
      note: () => {},
      forget: () => {}
    }
  }
  return createHostAutomaticSwitchAdapters({
    settings: rig.settings,
    isAgyHost: () => false,
    stateKey: (provider, extra) => rig.stateKey(provider, extra),
    cooldownKeys: (provider, at) => activeCooldownKeys(rig.settings(), provider, null, at),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: HostAutomaticSwitchAdapterDeps requires a class with private members; this test only exercises the three methods checked by Pick above.
    hostAccountSelection: () => hostSelection as unknown as HostAccountSelectionService,
    usageRateLimits: () => null,
    structuredAgentLaunchEnv: () => ({}),
    launchHome: async () => rig.home,
    hostLaunchHome: async () => rig.home,
    resolveWorkspacePath: async () => root,
    requireStore: () => ({
      getSettings: rig.settings,
      updateSettings: rig.applySettings,
      flushPendingOrThrowAsync: async () => {}
    }),
    onAntigravityAccountSwitched: async () => ({}),
    terminalRuntime
  }).get('codex')!
}

export function createCodexBackupResetRateLimits(t0: number, resetAt: number) {
  const backupReading: ProviderRateLimits = {
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt: t0,
    session: null,
    weekly: {
      usedPercent: 100,
      resetsAt: resetAt,
      resetDescription: null,
      windowMinutes: 10_080
    },
    usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
  }
  const observations = indexAccountUsageObservations(null, [
    { accountId: 'b', rateLimits: backupReading }
  ])
  return {
    cachedUsageRevision: () => 1,
    cachedAntigravityAccounts: () => [],
    cachedAccountUsage: () => observations
  }
}
