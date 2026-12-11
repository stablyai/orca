import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAgentAvailability } from '../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { BotAgent } from '../../../../shared/bot-types'
import { botAutomationSetup } from '../../../../shared/bots/bot-agent-setup'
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
          },
          (id) => activeStore.listAutomations().find((entry) => entry.id === id)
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
      dtstart: Date.now(),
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

  it('moves pins with the bot’s new model and effort, and lets a rerun finish a refused move', async () => {
    const bot = await bots.create({ name: 'Mover', avatar: mascotAvatar('A1'), agent: 'claude' })
    const wsId = `folder:${bot.folderWorkspaceId}`
    const pinOne = createBotAutomation(bot.id, wsId, 'Pin one', 'claude', { pinned: 'claude' })
    const pinTwo = createBotAutomation(bot.id, wsId, 'Pin two', 'claude', {
      enabled: false,
      pinned: 'claude'
    })
    const follower = createBotAutomation(bot.id, wsId, 'Follower', 'claude')
    const otherPin = createBotAutomation(bot.id, wsId, 'Other pin', 'gemini', { pinned: 'gemini' })

    refuseAutomationId = pinTwo.id
    const launch = { model: 'fixture/codex-pro', options: { effort: 'high' } }
    const partial = await updateBot(
      { botId: bot.id, updates: { agent: 'codex', launch } },
      rpcContext()
    )

    expect(partial).toMatchObject({ movedAutomations: 1, failedAutomations: 1 })
    expect(partial.bot.agent).toBe('codex')
    expect(partial.bot.launch).toEqual(launch)
    expect(partial.bot.migratingAutomationsFrom).toEqual(['claude'])
    expect(
      botAutomationSetup(
        store.listAutomations().find((entry) => entry.id === pinOne.id)!.bot!,
        partial.bot
      )
    ).toEqual({ agent: 'codex', launch, own: false })
    expect(
      store.listAutomations().find((entry) => entry.id === pinTwo.id)!.bot!.agentSetup?.agent
    ).toBe('claude')
    expect(store.listAutomations().find((entry) => entry.id === follower.id)!.agentId).toBe('codex')
    expect(
      store.listAutomations().find((entry) => entry.id === otherPin.id)!.bot!.agentSetup?.agent
    ).toBe('gemini')

    // Rerun finishes the remaining pin and clears migratingAutomationsFrom.
    refuseAutomationId = null
    const finished = await updateBot({ botId: bot.id, updates: { agent: 'codex' } }, rpcContext())
    expect(finished).toMatchObject({ movedAutomations: 1 })
    expect(finished.failedAutomations).toBeUndefined()
    expect(finished.bot.migratingAutomationsFrom).toBeUndefined()
    const movedPinTwo = store.listAutomations().find((entry) => entry.id === pinTwo.id)!
    expect(movedPinTwo.agentId).toBe('codex')
    expect(botAutomationSetup(movedPinTwo.bot!, finished.bot)).toEqual({
      agent: 'codex',
      launch,
      own: false
    })
  })

  it('recovers an interrupted Home adoption migration on profile reload', async () => {
    const bot = await bots.create({ name: 'Adopter', avatar: mascotAvatar('A1'), agent: 'claude' })
    const wsId = `folder:${bot.folderWorkspaceId}`
    const pin = createBotAutomation(bot.id, wsId, 'Pinned old', 'claude', { pinned: 'claude' })
    const other = createBotAutomation(bot.id, wsId, 'Pinned other', 'gemini', { pinned: 'gemini' })
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })

    // Simulate interruption during setHome migration so the pin is not updated before exit.
    refuseAutomationId = pin.id
    const adopted = await bots.setHome(
      bot.id,
      'owner',
      { sessionId: 'orca_session_id:fixture-home', agent: 'codex' },
      'codex'
    )
    expect(adopted.agent).toBe('codex')
    expect(adopted.migratingAutomationsFrom).toEqual(['claude'])

    await closeTestStores()
    const reloaded = createStore()
    const reloadedBot = reloaded.getBots().find((entry) => entry.id === bot.id)!
    expect(reloadedBot.agent).toBe('codex')
    expect(reloadedBot.migratingAutomationsFrom).toBeUndefined()
    const recoveredPin = reloaded.listAutomations().find((entry) => entry.id === pin.id)!
    expect(recoveredPin.agentId).toBe('codex')
    expect(recoveredPin.bot?.agentSetup).toBeUndefined()
    expect(
      reloaded.listAutomations().find((entry) => entry.id === other.id)!.bot?.agentSetup?.agent
    ).toBe('gemini')
  })
})
