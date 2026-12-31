import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { BotController } from '../core/bot-controller'
import { localBotHomeFilesystem, writeBotHome } from '../workspaces/bot-home'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from '../turns/bot-turn-rows'
import { makeTestBot } from '../core/bot.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_LOCATION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

async function createBotHarness(initial: Bot) {
  const botsRoot = await mkdtemp(join(tmpdir(), 'orca-bot-switch-'))
  tempDirs.push(botsRoot)
  let savedBot: Bot = { ...initial, folder: initial.id }
  await writeBotHome(localBotHomeFilesystem, join(botsRoot, savedBot.id), savedBot)
  const agentChangedCalls: Bot[] = []
  const store = {
    getBots: () => [savedBot],
    saveBot: (next: Bot) => {
      savedBot = next
    },
    removeBot: () => {},
    getProjectGroups: () => [],
    createProjectGroup: () => ({ id: 'pg', name: 'Bots', hidden: true, createdAt: 0 }),
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => {},
    getRepos: () => [],
    getSettings: () => ({}),
    flushPendingOrThrowAsync: async () => undefined
  }
  const bots = new BotController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RuntimeStore subset for BotController tests.
    getStore: () => store as never,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async () => {
      throw new Error('unused')
    },
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    botAgentChanged: (next) => agentChangedCalls.push(next),
    botsRoot: () => botsRoot,
    slackIconsRoot: () => join(botsRoot, 'icons'),
    shareRolesFile: () => join(botsRoot, 'bot-share-roles.json'),
    filesystem: localBotHomeFilesystem
  })
  const rootBySession = new Map<string, string>()
  const wiring = botStructuredSessionWiring({
    store: () => store,
    bots,
    chats: NO_BOT_CHAT_JOURNAL,
    work: {
      turnNote: async () => null,
      handedOver: () => {},
      turnEnded: () => {}
    },
    lookAround: {
      botOfLook: () => null,
      botOfTidyUp: () => null,
      lookTurnIsQuiet: () => false
    },
    turnReplied: () => {},
    rootOfSession: (id) => rootBySession.get(id) ?? id
  })
  return {
    botsRoot,
    bots,
    wiring,
    rootBySession,
    agentChangedCalls,
    bot: () => savedBot
  }
}

function switchRecord(
  partial: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'options'> & {
    location: Pick<AgentSessionRecord['location'], 'workspaceId'>
  }
): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onProviderSwitched reads only these record fields.
  return partial as AgentSessionRecord
}

describe('bot composer harness switch default sync', () => {
  it('requires consent for a Home switch and keeps a Side switch out of the saved bot defaults', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const env = await createBotHarness(initial)
    for (const scenario of ['side', 'moved', 'home']) {
      const home = scenario !== 'side'
      const sessionId = home ? 'owner-home' : 'owner-side'
      const rig = await createQueuedMessageTestRig({
        agent: 'claude',
        sessionId,
        restartable: true,
        location: {
          ...HOST_TEST_LOCATION,
          workspaceId: folderWorkspaceKey(initial.folderWorkspaceId),
          workspaceKind: 'folder'
        },
        hostDeps: {
          resolveSwitchAccountHome: async () => ({
            variable: 'CODEX_HOME',
            path: '/private-fixture/codex'
          }),
          onProviderSwitched: env.wiring.onProviderSwitched
        }
      })
      try {
        const request = {
          sessionId,
          agent: 'codex',
          model: 'gpt-5.4',
          effort: 'high',
          operationId: 'switch'
        }
        const authority = {
          checkOwner: () => {
            if (scenario === 'moved' && rig.store.getRecord(sessionId)?.provider === 'codex') {
              throw new Error('Home changed after the chat commit')
            }
          },
          ownerHome: home,
          defaultMatches: () => {
            const bot = env.bot()
            return (
              bot.agent === 'codex' &&
              bot.chatAgent === 'codex' &&
              bot.launch?.model === 'gpt-5.4' &&
              bot.launch.options?.effort === 'high'
            )
          },
          readCatalog: async () => ({
            origin: 'probe' as const,
            fetchedAt: 1,
            models: [
              {
                id: 'gpt-5.4',
                label: 'GPT',
                isDefault: true,
                efforts: [
                  { value: 'high', label: 'High' },
                  { value: 'low', label: 'Low' }
                ]
              }
            ]
          })
        }
        await expect(
          rig.host.mutations.setAgent({ ...request, updateBotDefault: !home }, authority)
        ).rejects.toThrow(/--update-bot-default/)
        expect(rig.store.getRecord(sessionId)?.provider).toBe('claude')
        expect(env.bot().agent).toBe('claude')
        const result = await rig.host.mutations.setAgent(
          { ...request, updateBotDefault: home },
          authority
        )
        expect(result.botDefault).toBe(
          scenario === 'moved' ? 'unconfirmed' : home ? 'updated' : 'unchanged'
        )
        if (scenario === 'home') {
          const edit = { ...request, effort: 'low', operationId: 'edit' }
          await expect(
            rig.host.mutations.setAgent({ ...edit, updateBotDefault: true }, authority)
          ).rejects.toThrow(/--update-bot-default/)
          expect(rig.store.getRecord(sessionId)?.options?.effort).toBe('high')
          await expect(rig.host.mutations.setAgent(edit, authority)).resolves.toMatchObject({
            botDefault: 'unchanged',
            current: { effort: 'low' }
          })
        }
        expect(rig.store.getRecord(sessionId)?.provider).toBe('codex')
        const saved = await localBotHomeFilesystem.readText(
          join(env.botsRoot, initial.id, 'bot.json')
        )
        expect(JSON.parse(saved ?? '{}')).toMatchObject({
          agent: scenario === 'home' ? 'codex' : 'claude'
        })
        expect(env.bot().launch).toEqual(
          scenario === 'home' ? { model: 'gpt-5.4', options: { effort: 'high' } } : initial.launch
        )
      } finally {
        await rig.dispose()
      }
    }
  })

  it('syncs bot.agent, bot.launch, chatAgent, bot.json, and automations on owner Home Chat switch and lands on computer-wide account with no launchedAccount/acquiredAccount', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      launch: { model: 'claude-opus-4-6', options: { effort: 'max' } },
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const env = await createBotHarness(initial)
    const location = {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey(initial.folderWorkspaceId),
      workspaceKind: 'folder' as const
    }
    const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
    const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location,
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched
      }
    })
    try {
      const sent = await rig.send('On Codex', undefined, {
        targetSelection: { agent: 'codex', options: { model: 'gpt-5.4', effort: 'high' } }
      }).result
      expect(sent.ok).toBe(true)
      await eventually(() => {
        expect(rig.store.getRecord('owner-home')?.provider).toBe('codex')
        expect(env.bot().agent).toBe('codex')
      })
      const switched = rig.store.getRecord('owner-home')!

      // Computer-wide account landing invariant: no per-chat launchedAccount or acquiredAccount.
      expect(switched.provider).toBe('codex')
      expect(switched.accountHome).toEqual(codexHome)
      expect(switched.launchedAccount).toBeUndefined()
      expect(switched.acquiredAccount).toBeUndefined()

      // Bot defaults updated atomically; bot.launch stores model/options only (never an account).
      expect(env.bot().agent).toBe('codex')
      expect(env.bot().chatAgent).toBe('codex')
      expect(env.bot().launch).toEqual({ model: 'gpt-5.4', options: { effort: 'high' } })
      expect(env.agentChangedCalls).toHaveLength(1)
      expect(env.agentChangedCalls[0]?.agent).toBe('codex')

      // Complete the running turn before switching back with no options.
      await eventually(() => {
        expect(rig.dispatch.mock.calls.length).toBeGreaterThan(0)
      })
      await rig.settleAccepted(rig.dispatch.mock.calls[0]![0].clientMessageId, 'codex-1')
      const sentBack = await rig.send('Back to Claude', undefined, {
        fence: rig.store.getConversation('owner-home')!.currentFence,
        targetSelection: { agent: 'claude' }
      }).result
      expect(sentBack.ok).toBe(true)
      await eventually(() => {
        expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
        expect(env.bot().agent).toBe('claude')
      })
      const switchedBack = rig.store.getRecord('owner-home')!
      expect(switchedBack.provider).toBe('claude')
      expect(switchedBack.accountHome).toEqual(claudeHome)
      expect(switchedBack.launchedAccount).toBeUndefined()
      expect(switchedBack.acquiredAccount).toBeUndefined()
      expect(env.bot().agent).toBe('claude')
      expect(env.bot().chatAgent).toBe('claude')
      expect(env.bot().launch).toBeUndefined()
    } finally {
      await rig.dispose()
    }
  })

  it('does not overwrite bot.agent or bot.launch for teammate Home Chat or teammate targetSelection on owner Home Chat', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      launch: { model: 'claude-opus-4-6' },
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude',
      shares: [
        {
          kind: 'account',
          shareId: 'share-alice',
          accountId: 'acct-alice',
          name: 'Alice',
          email: 'alice@example.com',
          addedAt: 1,
          homeSessionId: 'alice-home',
          homeAgent: { sessionId: 'alice-home', agent: 'claude' }
        }
      ]
    })
    const env = await createBotHarness(initial)
    const workspaceId = folderWorkspaceKey(initial.folderWorkspaceId)

    // Teammate Home Chat switch
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'alice-home',
        provider: 'codex',
        options: { model: 'gpt-5.4' },
        location: { workspaceId }
      }),
      'claude'
    )
    expect(env.bot().agent).toBe('claude')
    expect(env.bot().launch).toEqual({ model: 'claude-opus-4-6' })
    expect(env.agentChangedCalls).toHaveLength(0)

    // Teammate /clear continuation of Home Chat does not mutate bot defaults
    env.rootBySession.set('alice-home-2', 'alice-home')
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'alice-home-2',
        provider: 'codex',
        location: { workspaceId }
      }),
      'claude'
    )
    expect(env.bot().agent).toBe('claude')
    expect(env.agentChangedCalls).toHaveLength(0)

    // Teammate typing a switch inside the owner's Home Chat does not mutate bot defaults
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'owner-home',
        provider: 'codex',
        options: { model: 'gpt-5.4' },
        location: { workspaceId }
      }),
      'claude',
      { by: 'device', deviceId: 'dev-alice', accountId: 'acct-alice', own: false }
    )
    expect(env.bot().agent).toBe('claude')
    expect(env.bot().launch).toEqual({ model: 'claude-opus-4-6' })
    expect(env.bot().chatAgent).toBe('claude')
    expect(env.agentChangedCalls).toHaveLength(0)

    // Combined queued cards on a signed-out host drop accountId/own; fail closed on shared bots
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'owner-home',
        provider: 'codex',
        options: { model: 'gpt-5.4' },
        location: { workspaceId }
      }),
      'claude',
      { by: 'device', deviceId: 'dev-alice' }
    )
    expect(env.bot().agent).toBe('claude')
    expect(env.agentChangedCalls).toHaveLength(0)

    // Declined teammate share Home does not fail open and mutate bot defaults
    await env.bots.update('bot-1', (b) => ({
      shares: b.shares?.map((s) => (s.kind === 'account' ? { ...s, declinedAt: 2 } : s))
    }))
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'alice-home',
        provider: 'codex',
        location: { workspaceId }
      }),
      'claude'
    )
    expect(env.bot().agent).toBe('claude')
    expect(env.agentChangedCalls).toHaveLength(0)
  })
})
