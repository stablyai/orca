import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAgentAvailability } from '../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { BotAgent } from '../../../../shared/bot-types'
import { assertBotPlacesUnchanged } from '../../../automations/bot-automation-place-refs'
import { syncBotAutomationAgents } from '../../../bots/bot-automation-agent-sync'
import { BotController } from '../../../bots/bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../../../bots/bot-home'
import type { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { RuntimeProjectGroupController } from '../../repositories/runtime-project-group-controller'
import type { RpcContext } from '../core'

const hostDetection = vi.hoisted((): { result: string[] | Error } => ({
  result: ['claude']
}))
const osHome = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../preflight/workspace-agent-detection', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  detectAgentsOnHost: async () => {
    if (hostDetection.result instanceof Error) {
      throw hostDetection.result
    }
    return hostDetection.result
  }
}))

import { updateBot } from './bots-update'

describe('bots.update agent switch', () => {
  let store: Store
  let bots: BotController
  let roster: AgentSessionAgentAvailability[]
  let refuseAutomationId: string | null

  function createBotsController(activeStore: Store): BotController {
    const projectGroups = new RuntimeProjectGroupController({
      getStore: () => activeStore,
      resolveRepo: vi.fn(),
      notifyReposChanged: vi.fn(),
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: vi.fn(async () => undefined),
      acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn()
    })
    return new BotController({
      getStore: () => activeStore,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: async (input) =>
        (await projectGroups.createFolderWorkspace(input)).folderWorkspace,
      deleteFolderWorkspace: vi.fn(async () => undefined),
      deleteBotAutomations: vi.fn(async () => undefined),
      leaveBotGroups: vi.fn(async () => undefined),
      botsRoot: () => botsRootFolder(),
      slackIconsRoot: () => join(testState.dir, 'bot-slack-icons'),
      filesystem: localBotHomeFilesystem,
      forgetBot: vi.fn(),
      botAgentChanged: (bot, previousAgents) =>
        syncBotAutomationAgents(
          activeStore.listAutomations(),
          bot,
          previousAgents,
          async (id, patch, since) => {
            if (id === refuseAutomationId) {
              throw new Error('transient_refusal')
            }
            const current = activeStore.listAutomations().find((entry) => entry.id === id)
            if (!current) {
              throw new Error('Automation not found.')
            }
            assertBotPlacesUnchanged(current, since)
            activeStore.updateAutomation(id, patch)
            await activeStore.flushPendingOrThrowAsync({ drainToStableGeneration: false })
          }
        )
    })
  }

  function rpcContext(): RpcContext {
    const runtime = {
      bots,
      requireStore: () => store,
      subscribeStructuredAgentAvailability: (
        listener: (agents: AgentSessionAgentAvailability[]) => void
      ) => {
        listener(roster)
        return () => {}
      },
      listRepos: () => [],
      listProjects: () => [],
      listVisibleProjectHostSetups: () => [],
      notifyMcpServersChanged: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies the runtime methods updateBot and hostBotAgentChoices invoke.
    return { runtime } as unknown as RpcContext
  }

  function createBotAutomation(
    botId: string,
    workspaceId: string,
    name: string,
    agentId: BotAgent,
    options?: { enabled?: boolean; pinned?: BotAgent }
  ) {
    return store.createAutomation({
      name,
      prompt: 'Fixture task',
      agentId,
      projectId: '',
      workspaceMode: 'existing',
      workspaceId,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: Date.UTC(2026, 0, 5, 9),
      enabled: options?.enabled ?? true,
      bot: {
        botId,
        runsIn: 'new',
        resultsTo: 'none',
        ...(options?.pinned
          ? { agentSetup: { agent: options.pinned, launch: { model: 'fixture/old-model' } } }
          : {})
      }
    })
  }

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-update-profile-'))
    osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bots-update-home-'))
    hostDetection.result = ['claude']
    roster = [
      { agent: 'claude', state: 'available', chatProgram: 'available' },
      { agent: 'codex', state: 'available', chatProgram: 'installable' }
    ]
    refuseAutomationId = null
    store = createStore()
    store.updateSettings({ agentDefaultSurface: 'chat' })
    bots = createBotsController(store)
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(osHome.dir, { recursive: true, force: true })
  })

  it('accepts agents Settings offers with an install step or after a failed detection check, and refuses disabled ones', async () => {
    const bot = await bots.create({ name: 'Fixture', avatar: mascotAvatar('A1'), agent: 'claude' })

    // Install-first agent (codex not detected, installable): botAgentChoices offers it, hostNewChatAgents does not.
    const installSwitch = await updateBot(
      { botId: bot.id, updates: { agent: 'codex' } },
      rpcContext()
    )
    expect(installSwitch.bot.agent).toBe('codex')
    expect(store.getBots().find((entry) => entry.id === bot.id)?.agent).toBe('codex')

    // Failed detection check: host detection throws, roster still offers installable codex via botAgentChoices.
    const second = await bots.create({
      name: 'Second',
      avatar: mascotAvatar('A1'),
      agent: 'claude'
    })
    hostDetection.result = new Error('detection_timeout')
    const afterFailedCheck = await updateBot(
      { botId: second.id, updates: { agent: 'codex' } },
      rpcContext()
    )
    expect(afterFailedCheck.bot.agent).toBe('codex')

    // Disabled in Agent settings: excluded from botAgentChoices, refused before saving.
    hostDetection.result = ['claude', 'codex']
    store.updateSettings({ disabledTuiAgents: ['codex'] })
    const third = await bots.create({ name: 'Third', avatar: mascotAvatar('A1'), agent: 'claude' })
    await expect(
      updateBot({ botId: third.id, updates: { agent: 'codex' } }, rpcContext())
    ).rejects.toThrow("codex isn't available for bots on this computer.")
    expect(store.getBots().find((entry) => entry.id === third.id)?.agent).toBe('claude')
  })

  it('moves pins onto the new model and effort, keeps the bot on its old agent after a refusal, and a rerun moves the rest', async () => {
    const bot = await bots.create({ name: 'Mover', avatar: mascotAvatar('A1'), agent: 'claude' })
    const wsId = `folder:${bot.folderWorkspaceId}`
    const pinOne = createBotAutomation(bot.id, wsId, 'Pin one', 'claude', { pinned: 'claude' })
    const pinTwo = createBotAutomation(bot.id, wsId, 'Pin two', 'claude', {
      enabled: false,
      pinned: 'claude'
    })
    const follower = createBotAutomation(bot.id, wsId, 'Follower', 'claude')
    const otherPin = createBotAutomation(bot.id, wsId, 'Other pin', 'gemini', { pinned: 'gemini' })
    const stored = (id: string) => store.listAutomations().find((entry) => entry.id === id)!

    refuseAutomationId = pinTwo.id
    const launch = { model: 'fixture/codex-pro', options: { effort: 'high' } }
    const switchToCodex = () =>
      updateBot({ botId: bot.id, updates: { agent: 'codex', launch } }, rpcContext())
    await expect(switchToCodex()).rejects.toThrow(
      'Could not move "Pin two", so the bot stays on claude. Moved: "Pin one". Run the same switch again to move the rest.'
    )
    expect(store.getBots().find((entry) => entry.id === bot.id)).toMatchObject({ agent: 'claude' })
    expect(stored(pinOne.id)).toMatchObject({
      agentId: 'codex',
      bot: { agentSetup: { agent: 'codex', launch } }
    })
    expect(stored(pinTwo.id).bot!.agentSetup?.agent).toBe('claude')
    expect(stored(follower.id).agentId).toBe('claude')

    refuseAutomationId = null
    const rerun = await switchToCodex()
    expect(rerun.movedAutomations).toBe(1)
    expect(rerun.bot).toMatchObject({ agent: 'codex', launch })
    expect(stored(pinTwo.id)).toMatchObject({
      agentId: 'codex',
      bot: { agentSetup: { agent: 'codex', launch } }
    })
    expect(stored(follower.id).agentId).toBe('codex')
    expect(stored(otherPin.id).bot!.agentSetup?.agent).toBe('gemini')
  })
})
