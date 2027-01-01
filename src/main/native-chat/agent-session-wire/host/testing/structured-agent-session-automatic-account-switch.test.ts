import { HostAccountMutationQueue } from '../../../../providers/accounts/host-account-mutation-queue'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  automaticAccountSwitchAfter,
  dismissAutomaticAccountSwitchCuts
} from '#shared/settings/host-owned-settings'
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
import { readSavedUsageLimitCut } from '../../recovery/structured-agent-session-usage-limit-chain'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000

it.each([14, 20, 40])(
  'after a %i second batch switches on a chain-0 cut with unknown destination, never re-fires after restart or Stop, and rolls back on lost race',
  checkSwitch
)

async function checkSwitch(seconds: number) {
  const root = await mkdtemp(join(tmpdir(), 'orca-auto-switch-'))
  let settings = getDefaultSettings(root)
  const queue = new HostAccountMutationQueue('claude', {
    getSettings: () => settings,
    updateSettings: (patch) => Object.assign(settings, patch)
  })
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
  let disableAtCommit: 'claude' | 'codex' | undefined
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
                    select: (id, beforeCommit) =>
                      queue.automaticSwitchIfIdle(async (idle) => {
                        if (disableAtCommit) {
                          settings = {
                            ...settings,
                            automaticAccountSwitchingByProvider: { [disableAtCommit]: false }
                          }
                        }
                        beforeCommit(() => idle() && !failSelection)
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
                      }),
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
    await originalHost.tabs.setSessionTabVisibility(SESSION, true)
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
    expect(settings.accountCooldowns?.claude).toEqual({ 'v1:m:current:all': RESET })
    expect(settings.automaticAccountSwitchHandledCuts?.claude).toBeUndefined()

    // Post-saveState rollback: beforeCommit writes state, select leaves 'current' active -> handled cut rolled back while source cooldown stays.
    failSelection = false
    noopSelection = true
    now += 300_001
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    expect(settings.accountCooldowns?.claude).toEqual({ 'v1:m:current:all': RESET })
    expect(settings.automaticAccountSwitchHandledCuts?.claude).toBeUndefined()

    // With no destination usage reading at all, moves to 'next' (saved order) and persists cooldown + handled cut.
    noopSelection = false
    disableAtCommit = 'claude'
    now += 300_001
    await host.usageLimitContinue.tick()
    expect(switches).toEqual([])
    expect(settings.automaticAccountSwitchingByProvider).toEqual({ claude: false })
    expect(settings.automaticAccountSwitchHandledCuts?.claude).toBeUndefined()

    settings = { ...settings, automaticAccountSwitchingByProvider: {} }
    disableAtCommit = 'codex'
    now += 300_001
    await queue.runMoves(async () => {
      await host.usageLimitContinue.tick()
      now += seconds * 1000
      await host.usageLimitContinue.tick()
      expect(switches).toEqual([])
    })
    await eventually(() => expect(switches).toEqual(['next']))
    expect(settings.accountCooldowns?.claude).toEqual({ 'v1:m:current:all': RESET })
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
}
