import { canFollowManagedAccount } from '../../../../providers/accounts/account-recovery-history'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  automaticAccountSwitchAfter,
  dismissAutomaticAccountSwitchCuts
} from '../../../../../shared/settings/host-owned-settings'
import { ClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeStateFile } from '../../../../claude-accounts/sign-in/claude-account-folder'
import {
  automaticSwitchCutIdentity,
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from '../../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import { ACP_LAUNCH_SPECS } from '../../../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import { readSavedUsageLimitCut } from '../../recovery/structured-agent-session-usage-limit-chain'
import { createAutomaticSwitchNoteWriter } from '../../structured-agent-session-orca-note'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000

it('switches immediately on a chain-0 cut with unknown destination, never re-fires after restart or Stop, and rolls back on lost race', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-auto-switch-'))
  let settings = getDefaultSettings(root)
  const ids = ['current', 'later', 'next']
  settings.claudeManagedAccounts = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.activeClaudeManagedAccountId = 'current'
  settings.activeClaudeManagedAccountIdsByRuntime = { host: 'current', wsl: {} }
  settings.providerAccountOrder = { claude: ['current', 'next', 'later'] }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const home = { variable: 'CLAUDE_CONFIG_DIR', path: router.accountHome('current') }
  const projects = join(home.path, 'projects')
  const transcriptPath = join(projects, 'test.jsonl')
  const switches: string[] = []
  let accountQueueIdle = true
  let failSelection = false
  let noopSelection = false
  let launchEnv: NodeJS.ProcessEnv = {}
  let switchPlannerCalls = 0
  let now = NOW + 1
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    for (const id of ids) {
      const folder = router.accountHome(id)
      await mkdir(folder, { recursive: true })
      await writeFile(
        claudeStateFile(folder, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      await writeFile(
        join(folder, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
      if (id !== 'current') {
        await symlink(projects, join(folder, 'projects'), 'junction')
      }
    }
    installClaudeProfileRouter(router)
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      attach: { accountHome: home },
      acquiredAccountHome: () => home,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => ({
          ...(await adapter.acquire(input)),
          launchAccount: {
            kind: 'fresh' as const,
            route: 'managed' as const,
            accountId: 'current',
            accountHome: home
          }
        })
      }),
      now: () => now,
      usageLimitAutoContinue: {
        isAccountSwitchingEnabled: () => true,
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
          [
            'claude',
            {
              provider: 'claude',
              label: 'Claude',
              after: () => automaticAccountSwitchAfter(settings, 'claude'),
              idle: () => true,
              stateKey: () => '',
              switch: (request) => {
                switchPlannerCalls += 1
                return switchAccountAfterLimit(
                  { ...request, provider: 'claude' },
                  {
                    lane: MANAGED_ACCOUNT_LANES.claude,
                    settings: () => settings,
                    saveState: (patch) => {
                      settings = { ...settings, ...patch }
                    },
                    rateLimits: null,
                    launchEnv: () => launchEnv,
                    launchHome: async () => home,
                    transcript: async () => transcriptPath,
                    canPrepare: () => accountQueueIdle,
                    select: async (id, beforeCommit) => {
                      beforeCommit(() => !failSelection)
                      if (noopSelection) {
                        return { activeAccountId: 'current' }
                      }
                      switches.push(id)
                      settings = {
                        ...settings,
                        activeClaudeManagedAccountId: id,
                        activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
                      }
                      return { activeAccountId: id }
                    },
                    now: () => now
                  }
                )
              }
            }
          ]
        ])
      }
    })
    const { host: originalHost, store } = rig
    await eventually(() =>
      expect(originalHost.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await originalHost.setSessionTabVisibility(SESSION, true)
    const { journal } = await originalHost.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: RESET,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    originalHost.usageLimitContinue.dispose()
    await rig.restartHostProcess()
    const { host } = rig
    const cut = await readSavedUsageLimitCut(
      host.collaboratorsForTests().deps.journalDatabase,
      SESSION
    )
    expect(cut).toMatchObject({ resetsAt: RESET })

    // Off or legacy through floor after cut: never switches.
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    settings = {
      ...settings,
      automaticAccountSwitching: true,
      automaticAccountSwitchHistory: { claude: { through: NOW + 1 } }
    }
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])

    // A person's host pick after the stop dismisses it: the stop never moves the host off that pick.
    settings = {
      ...settings,
      automaticAccountSwitchHistory: undefined,
      ...dismissAutomaticAccountSwitchCuts(settings, ['claude'], now)
    }
    now += 60_000
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])

    // Non-subscription ANTHROPIC_API_KEY env is skipped, and unchanged ticks do not re-probe.
    settings = { ...settings, automaticAccountSwitchFloors: undefined }
    launchEnv = { ANTHROPIC_API_KEY: 'sk-ant-test' }
    switchPlannerCalls = 0
    await host.usageLimitContinue.tick()
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    expect(switchPlannerCalls).toBe(1)
    launchEnv = {}
    now += 300_001

    // Busy account mutation or lost race before/after saveState: rolls back persisted cooldown.
    accountQueueIdle = false
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    accountQueueIdle = true
    failSelection = true
    now += 300_001
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    expect(settings.accountCooldowns?.claude).toEqual({ current: RESET })
    expect(settings.automaticAccountSwitchHandledCuts?.claude).toBeUndefined()

    // Post-saveState rollback: beforeCommit writes state, select leaves 'current' active -> handled cut rolled back while source cooldown stays.
    failSelection = false
    noopSelection = true
    now += 300_001
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    expect(settings.accountCooldowns?.claude).toEqual({ current: RESET })
    expect(settings.automaticAccountSwitchHandledCuts?.claude).toBeUndefined()

    // With no destination usage reading at all, moves to 'next' (saved order) and persists cooldown + handled cut.
    noopSelection = false
    now += 300_001
    await host.usageLimitContinue.tick()
    expect(switches).toEqual(['next'])
    expect(settings.accountCooldowns?.claude).toEqual({ current: RESET })
    expect(settings.automaticAccountSwitchHandledCuts?.claude).toEqual([
      automaticSwitchCutIdentity(SESSION, cut!)
    ])

    // Manual return to 'current' + host restart: the already-handled cut never re-fires.
    settings = {
      ...settings,
      activeClaudeManagedAccountId: 'current',
      activeClaudeManagedAccountIdsByRuntime: { host: 'current', wsl: {} }
    }
    host.usageLimitContinue.dispose()
    await rig.restartHostProcess()
    await rig.host.usageLimitContinue.tick()
    expect(switches).toEqual(['next'])
  } finally {
    await rig?.dispose()
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
})

it('switches on the first live-session sweep across concurrent lease renewal and unrelated settings writes, while superseding on relevant settings changes without pinning a 5-minute skip', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-auto-switch-race-'))
  let settings = getDefaultSettings(root)
  const ids = ['current', 'next']
  settings.claudeManagedAccounts = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.activeClaudeManagedAccountId = 'current'
  settings.activeClaudeManagedAccountIdsByRuntime = { host: 'current', wsl: {} }
  settings.providerAccountOrder = { claude: ['current', 'next'] }
  settings.automaticAccountSwitching = true
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const home = { variable: 'CLAUDE_CONFIG_DIR', path: router.accountHome('current') }
  const projects = join(home.path, 'projects')
  const transcriptPath = join(projects, 'test.jsonl')
  const switches: string[] = []
  let now = NOW + 1
  let midFlight: (() => Promise<void>) | undefined
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    for (const id of ids) {
      const folder = router.accountHome(id)
      await mkdir(folder, { recursive: true })
      await writeFile(
        claudeStateFile(folder, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      await writeFile(
        join(folder, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
      if (id !== 'current') {
        await symlink(projects, join(folder, 'projects'), 'junction')
      }
    }
    installClaudeProfileRouter(router)
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      attach: { accountHome: home },
      acquiredAccountHome: () => home,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => ({
          ...(await adapter.acquire(input)),
          launchAccount: {
            kind: 'fresh' as const,
            route: 'managed' as const,
            accountId: 'current',
            accountHome: home
          }
        })
      }),
      now: () => now,
      usageLimitAutoContinue: {
        isAccountSwitchingEnabled: () => true,
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
          [
            'claude',
            {
              provider: 'claude',
              label: 'Claude',
              after: () => automaticAccountSwitchAfter(settings, 'claude'),
              idle: () => true,
              stateKey: () => '',
              switch: (request) =>
                switchAccountAfterLimit(
                  { ...request, provider: 'claude' },
                  {
                    lane: MANAGED_ACCOUNT_LANES.claude,
                    settings: () => settings,
                    saveState: (patch) => {
                      settings = { ...settings, ...patch }
                    },
                    rateLimits: null,
                    launchEnv: () => ({}),
                    launchHome: async () => {
                      await midFlight?.()
                      return home
                    },
                    transcript: async () => transcriptPath,
                    canPrepare: () => true,
                    select: async (id, beforeCommit) => {
                      beforeCommit(() => true)
                      switches.push(id)
                      settings = {
                        ...settings,
                        activeClaudeManagedAccountId: id,
                        activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
                      }
                      return { activeAccountId: id }
                    },
                    now: () => now
                  }
                )
            }
          ]
        ])
      }
    })
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await host.setSessionTabVisibility(SESSION, true)
    const liveFence = store.getRecord(SESSION)!.lease.runtimeFence
    const { journal } = await host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, { resetsAt: RESET, fence: liveFence })

    // A relevant concurrent settings write (disabling the switch mid-flight) supersedes cleanly,
    // and re-enabling switches on the very next sweep without a 5-minute skip.
    midFlight = async () => {
      settings = { ...settings, automaticAccountSwitching: false }
    }
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    expect(settings.automaticAccountSwitchHandledCuts?.claude).toBeUndefined()

    // Re-enable and run the first live-session sweep while both a 10s lease renewal (replacing
    // store.getRecord(SESSION)) and an unrelated settings write land during transcript lookup.
    settings = { ...settings, automaticAccountSwitching: true }
    now += 10_000
    const recordBefore = store.getRecord(SESSION)
    midFlight = async () => {
      await store.renewLease({
        sessionId: SESSION,
        fence: liveFence,
        childProbe: { outcome: 'identity-matched', matchedOn: ['held-child'] },
        now
      })
      settings = {
        ...settings,
        terminalFontSize: (settings.terminalFontSize ?? 13) + 1,
        agentDefaultEnv: { ...settings.agentDefaultEnv, codex: { CODEX_ONLY: '1' } }
      }
    }
    await host.usageLimitContinue.tick()
    expect(store.getRecord(SESSION)).not.toBe(recordBefore)
    expect(switches).toEqual(['next'])
    expect(settings.accountCooldowns?.claude).toEqual({ current: RESET })
  } finally {
    await rig?.dispose()
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
})

it('picks up a provider added only through automaticSwitchAdapters without core edits', async () => {
  const openCodeSpec = ACP_LAUNCH_SPECS.find((spec) => spec.agent === 'opencode')!
  const profileId = '11111111-1111-4111-8111-111111111111'
  const home = {
    kind: 'opencode' as const,
    locator: { kind: 'managed' as const, managedProfileId: profileId }
  }
  let now = NOW + 1
  let stateVersion = 'v1'
  let readyToMove = false
  let superseded = false
  const observed: { provider: AutomaticSwitchProvider; launchedAccountId?: string }[] = []
  let committed = 0
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  try {
    rig = await createQueuedMessageTestRig({
      hostDeps: {
        agents: structuredAgentsDeclaringNothing([acpStructuredAgentDefinition(openCodeSpec)])
      },
      attach: {
        provider: 'opencode',
        agent: 'opencode',
        providerHandle: undefined,
        accountHome: home
      },
      acquiredAccountHome: () => home,
      accountKey: () => profileId,
      now: () => now,
      usageLimitAutoContinue: {
        isAccountSwitchingEnabled: () => true,
        isSupersededRun: () => superseded,
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
          [
            'opencode',
            {
              provider: 'opencode',
              label: 'OpenCode',
              after: () => 0,
              idle: () => true,
              stateKey: () => stateVersion,
              switch: async (request) => {
                const trigger = request.cuts[0]
                if (!trigger) {
                  return undefined
                }
                observed.push({
                  provider: request.provider,
                  launchedAccountId: trigger.launchedAccountId
                })
                if (!readyToMove) {
                  return undefined
                }
                superseded = stateVersion === 'v2'
                return request.commitAtCut(trigger, async () => {
                  if (stateVersion === 'v3') {
                    superseded = true
                    if (!request.isCurrent(trigger)) {
                      return undefined
                    }
                  }
                  committed += 1
                  return trigger
                })
              }
            }
          ]
        ])
      }
    })
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await host.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: RESET,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })

    // Unchanged stateKey backs off after an unsuccessful probe.
    await host.usageLimitContinue.tick()
    await host.usageLimitContinue.tick()
    expect(observed).toEqual([{ provider: 'opencode', launchedAccountId: profileId }])
    expect(committed).toBe(0)

    // A newer run wins while the adapter is choosing an account.
    stateVersion = 'v2'
    readyToMove = true
    now += 1_000
    await host.usageLimitContinue.tick()
    expect(observed).toEqual([
      { provider: 'opencode', launchedAccountId: profileId },
      { provider: 'opencode', launchedAccountId: profileId }
    ])
    expect(committed).toBe(0)

    superseded = false
    stateVersion = 'v3'
    await host.usageLimitContinue.tick()
    expect(committed).toBe(0)

    superseded = false
    stateVersion = 'v4'
    await host.usageLimitContinue.tick()
    expect(committed).toBe(1)

    const snapshot = await readTestJournalSnapshot(journal)
    const note = snapshot.items.find(
      (item) =>
        item.body.kind === 'status' &&
        item.body.text === 'Switched this host to the next OpenCode account automatically.'
    )
    expect(note).toBeUndefined()
  } finally {
    await rig?.dispose()
  }
})

it('writes one in-place Orca reason notice per skip reason, revises in place when state changes, and writes no note for agents without a switch adapter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-auto-switch-reasons-'))
  let settings = getDefaultSettings(root)
  const makeAccount = (id: string) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth' as const,
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  })
  settings = {
    ...settings,
    claudeManagedAccounts: [makeAccount('current')],
    activeClaudeManagedAccountId: 'current',
    activeClaudeManagedAccountIdsByRuntime: { host: 'current', wsl: {} },
    automaticAccountSwitching: true
  }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const home = { variable: 'CLAUDE_CONFIG_DIR', path: router.accountHome('current') }
  const projects = join(home.path, 'projects')
  const transcriptPath = join(projects, 'test.jsonl')
  let transcript: string | undefined = transcriptPath
  let stateVersion = 'v1'
  let now = NOW + 1
  const readNotices = async (
    journal: Awaited<ReturnType<typeof rig.host.conversation>>['journal']
  ) =>
    (await readTestJournalSnapshot(journal)).items
      .filter((item) => item.body.kind === 'status' && item.body.tone === 'notice')
      .map((item) => (item.body.kind === 'status' ? item.body.text : ''))
  let rig!: Awaited<ReturnType<typeof createQueuedMessageTestRig>>
  let unsupportedRig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    const writeLogin = async (id: string, signedIn: boolean) => {
      const folder = router.accountHome(id)
      await mkdir(folder, { recursive: true })
      await writeFile(
        claudeStateFile(folder, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      if (signedIn) {
        await writeFile(
          join(folder, '.credentials.json'),
          JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
        )
      }
      if (id !== 'current') {
        await symlink(projects, join(folder, 'projects'), 'junction').catch(() => {})
      }
    }
    await writeLogin('current', true)
    installClaudeProfileRouter(router)
    const reader = async () => transcript
    const targetHome = async () => ({ ...home, path: router.accountHome('next') })
    const adapter: AutomaticSwitchAdapter = {
      provider: 'claude',
      label: 'Claude',
      after: () => 0,
      idle: () => true,
      stateKey: () => stateVersion,
      canFollow: (cut, current) =>
        canFollowManagedAccount('claude', cut, current, reader, {}, targetHome),
      switch: (request) =>
        switchAccountAfterLimit(
          { ...request, provider: 'claude' },
          {
            lane: MANAGED_ACCOUNT_LANES.claude,
            settings: () => settings,
            saveState: (patch) => {
              settings = { ...settings, ...patch }
            },
            rateLimits: null,
            launchEnv: () => ({}),
            launchHome: async () => home,
            deferChatHistory: true,
            transcript: reader,
            canPrepare: () => true,
            select: async (id, beforeCommit) => {
              beforeCommit(() => true)
              settings = {
                ...settings,
                activeClaudeManagedAccountId: id,
                activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
              }
              return { activeAccountId: id }
            },
            now: () => now
          }
        )
    }
    const auto = {
      isAccountSwitchingEnabled: () => true,
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        ['claude', adapter]
      ])
    }
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      attach: { accountHome: home },
      acquiredAccountHome: () => home,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => ({
          ...(await adapter.acquire(input)),
          launchAccount: {
            kind: 'fresh' as const,
            route: 'managed' as const,
            accountId: 'current',
            accountHome: home
          }
        })
      }),
      now: () => now,
      usageLimitAutoContinue: auto
    })
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await rig.host.setSessionTabVisibility(SESSION, true)
    const { journal } = await rig.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: RESET,
      fence: rig.store.getRecord(SESSION)!.lease.runtimeFence
    })

    const steps: [() => Promise<void> | void, string][] = [
      [
        () => {},
        "Claude is out of usage. You only have one Claude account saved, so there's nothing to switch to."
      ],
      [
        async () => {
          settings = {
            ...settings,
            claudeManagedAccounts: [makeAccount('current'), makeAccount('next')],
            pausedAccounts: { claude: ['next'] }
          }
          await writeLogin('next', false)
        },
        'Claude is out of usage and your other accounts are paused. Resume one in Settings to switch.'
      ],
      [
        () => {
          settings = { ...settings, pausedAccounts: {} }
        },
        'Claude is out of usage. Your other accounts need signing in again before Orca can switch.'
      ],
      [
        async () => {
          await writeLogin('next', true)
          settings = { ...settings, accountCooldowns: { claude: { next: RESET } } }
        },
        'All saved Claude accounts are out of usage. This chat will continue once one resets.'
      ],
      [
        () => {
          settings = { ...settings, accountCooldowns: {} }
          transcript = undefined
        },
        "Claude is out of usage, but this chat can't continue on another account. Start a new chat to use one."
      ]
    ]
    for (const [i, [setup, expected]] of steps.entries()) {
      await setup()
      stateVersion = `v${i + 2}`
      now += 1_000
      await rig.host.usageLimitContinue.tick()
      await rig.host.usageLimitContinue.tick()
      await eventually(async () => expect(await readNotices(journal)).toEqual([expected]))
    }

    expect(settings.activeClaudeManagedAccountId).toBe('next')
    expect(rig.dispatch).not.toHaveBeenCalled()
    transcript = transcriptPath
    stateVersion = 'switched'
    now += 1_000
    const beforeSwitch = await readNotices(journal)
    await rig.host.usageLimitContinue.tick()
    expect(await readNotices(journal)).toEqual(beforeSwitch)

    // Agents without a switch adapter get no automatic-switch note (the usage-limit stop card stands alone).
    unsupportedRig = await createQueuedMessageTestRig({
      now: () => now,
      usageLimitAutoContinue: auto
    })
    await eventually(() =>
      expect(unsupportedRig!.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe(
        'ready'
      )
    )
    await unsupportedRig.host.setSessionTabVisibility(SESSION, true)
    const otherJournal = (await unsupportedRig.host.conversation(SESSION)).journal
    await appendUsageLimitedTurn(otherJournal, {
      resetsAt: RESET,
      fence: unsupportedRig.store.getRecord(SESSION)!.lease.runtimeFence
    })
    await unsupportedRig.host.usageLimitContinue.tick()
    await unsupportedRig.host.usageLimitContinue.tick()
    expect(await readNotices(otherJournal)).toEqual([])

    // Writer attempts remaining cuts after one write fails.
    let failNext = true
    const realHost = rig.host
    const realRecord = rig.store.getRecord(SESSION)!
    const noteHost: Parameters<typeof createAutomaticSwitchNoteWriter>[0] = {
      deps: realHost.deps,
      conversation: async (id) => {
        if (failNext) {
          failNext = false
          throw new Error('transient')
        }
        return realHost.conversation(id)
      }
    }
    const writer = createAutomaticSwitchNoteWriter(
      noteHost,
      () => true,
      () => {}
    )
    const cutBad = {
      id: SESSION,
      record: realRecord,
      home,
      cut: {
        chain: 0 as const,
        fence: realRecord.lease.runtimeFence,
        turnItemId: 't-bad',
        turnEndedAt: NOW,
        resetsAt: RESET
      }
    }
    const cutGood = {
      id: SESSION,
      record: realRecord,
      home,
      cut: {
        chain: 0 as const,
        fence: realRecord.lease.runtimeFence,
        turnItemId: 't-good',
        turnEndedAt: NOW,
        resetsAt: RESET
      }
    }
    const wroteAll = await writer.writeResult(
      {
        reasons: [
          { cut: cutBad, reason: 'all-cooling-down' },
          { cut: cutGood, reason: 'all-cooling-down' }
        ]
      },
      'Claude',
      () => true
    )
    expect(wroteAll).toBe(false)
    expect(await readNotices(journal)).toContain(
      'All saved Claude accounts are out of usage. This chat will continue once one resets.'
    )
  } finally {
    await unsupportedRig?.dispose()
    await rig?.dispose()
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
})
