import { createClaudeAutomaticTerminalAdapter } from '../../runtime/session-lifecycle/projection/automatic-terminal-adapters'
import {
  recordReattachedLaunch,
  terminalUsesClaudeCopyLogin
} from '../../runtime/terminal/launch/launch-evidence'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { makeMoverTestDouble } from '../../runtime/terminal/recovery/terminal-usage-limit-gate.test-fixture'
import {
  makeMockRuntime,
  makeClaudePty,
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
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createRenewalRig, HOUR, NOW } from './automatic-switch-renewal.test-fixture'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'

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

it('counts only absolute guest folders as separate WSL logins before and after reattach', () => {
  for (const folder of ['~/work', 'C:\\work', '/home/user/work']) {
    const config = {
      agentCopy: 'claude.work',
      agentArgs: '',
      agentEnv: { CLAUDE_CONFIG_DIR: folder }
    }
    const pty = { ...makeClaudePty(config, false, 'claude'), isWsl: true }
    expect(terminalUsesClaudeCopyLogin(pty)).toBe(folder === '/home/user/work')
    const restored = { ...pty, launchEvidence: undefined }
    recordReattachedLaunch(
      restored,
      'process',
      { launchToken: 'launch', launchConfig: config },
      'main'
    )
    expect(terminalUsesClaudeCopyLogin(restored)).toBe(folder === '/home/user/work')
  }
})

it.each(
  ['token', 'gateway', 'teams gateway', 'shared', 'standard'].flatMap((kind) => [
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
    const envs: Record<string, Record<string, string>> = {
      token: { CLAUDE_CODE_OAUTH_TOKEN: 'fixture' },
      gateway: { ANTHROPIC_BASE_URL: 'https://gateway.example' }
    }
    const agent = kind === 'teams gateway' ? 'claude-agent-teams' : 'claude'
    const config = {
      agentCopy: kind === 'standard' ? undefined : `${agent}.work`,
      agentArgs: '',
      agentEnv: envs[kind === 'teams gateway' ? 'gateway' : kind] ?? {}
    }
    const pty = makeClaudePty(config, launch === 'reattached', agent)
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
