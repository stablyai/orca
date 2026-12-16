import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { automaticAccountSwitchAfter } from '../../../../../shared/settings/host-owned-settings'
import { installClaudeAccountPins } from '../../../../claude-accounts/profiles/routing/claude-account-pins'
import { ClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeStateFile } from '../../../../claude-accounts/sign-in/claude-account-folder'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from '../../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import {
  HOST_TEST_LOCATION as LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

type SwitchRun = {
  tick: () => Promise<void>
  switches: string[]
  selected: () => string | null | undefined
  handledCuts: () => unknown
}

async function withUsageLimitedChat(
  run: (rig: SwitchRun) => Promise<void>,
  duringSwitch?: () => void
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'orca-pinned-switch-'))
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
  const now = NOW + 1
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
        // The chat's history is readable from 'next', so a switch may move it there.
        await symlink(projects, join(folder, 'projects'), 'junction')
      }
    }
    installClaudeProfileRouter(router)
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      attach: { accountHome: home },
      acquiredAccountHome: () => home,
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
                    launchHome: async () => home,
                    transcript: async () => transcriptPath,
                    canPrepare: () => {
                      duringSwitch?.()
                      return true
                    },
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
    const { host: originalHost, store } = rig
    await eventually(() =>
      expect(originalHost.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await originalHost.setSessionTabVisibility(SESSION, true)
    const { journal } = await originalHost.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 60 * 60_000,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    originalHost.usageLimitContinue.dispose()
    await rig.restartHostProcess()
    settings = {
      ...settings,
      automaticAccountSwitching: true,
      automaticAccountSwitchFloors: undefined
    }

    const live = rig
    await run({
      tick: () => live.host.usageLimitContinue.tick(),
      switches,
      selected: () => settings.activeClaudeManagedAccountId,
      handledCuts: () => settings.automaticAccountSwitchHandledCuts?.claude
    })
  } finally {
    installClaudeAccountPins(undefined)
    await rig?.dispose()
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
}

const pinBotHome = () =>
  installClaudeAccountPins({
    bot: (workspaceId) => (workspaceId === LOCATION.workspaceId ? 'bot-account' : null)
  })

it("never moves the host's account when a chat pinned to a bot account hits its limit", async () => {
  await withUsageLimitedChat(async ({ tick, switches, selected, handledCuts }) => {
    // The chat's workspace is a bot's home pinned to its own account: its limit moves nothing.
    pinBotHome()
    await tick()
    expect(switches).toEqual([])
    expect(selected()).toBe('current')
    expect(handledCuts()).toBeUndefined()

    // The same chat unpinned switches the host as before.
    installClaudeAccountPins(undefined)
    await tick()
    expect(switches).toEqual(['next'])
  })
})

it("drops a switch already under way once the chat's workspace is pinned to a bot account", async () => {
  let pinned = false
  await withUsageLimitedChat(
    async ({ tick, switches, selected }) => {
      await tick()
      expect(pinned).toBe(true)
      expect(switches).toEqual([])
      expect(selected()).toBe('current')
    },
    () => {
      // The bot takes this workspace as its home while the switch is preparing.
      pinned = true
      pinBotHome()
    }
  )
})
