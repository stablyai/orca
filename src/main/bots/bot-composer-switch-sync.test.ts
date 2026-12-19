import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { BotController } from './bot-controller'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { botSessionInstructions } from './bot-session-instructions'
import { botConversations } from './bot-conversations'
import { deliverBotRunResult } from './bot-run-results'
import { rejectedSendRefusal } from '../external-conversations/external-conversation-failure'
import { ConversationEvents } from '../external-conversations/external-conversation-events'
import { makeTestBot } from './bot.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_LOCATION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import { HOST_CLOCK } from '../external-conversations/external-conversation-host'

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
  partial: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'options' | 'permissionMode'> & {
    location: Pick<AgentSessionRecord['location'], 'workspaceId'>
  }
): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onProviderSwitched reads only these record fields.
  return partial as AgentSessionRecord
}

describe('bot composer harness switch default sync', () => {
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

  it('syncs bot.agent, bot.launch, and chatAgent on /clear descendant of owner Home Chat', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      launch: { model: 'claude-opus-4-6' },
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const env = await createBotHarness(initial)
    env.rootBySession.set('owner-home-cleared', 'owner-home')
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'owner-home-cleared',
        provider: 'codex',
        options: { model: 'gpt-5.4' },
        location: { workspaceId: folderWorkspaceKey(initial.folderWorkspaceId) }
      }),
      'claude'
    )
    expect(env.bot().agent).toBe('codex')
    expect(env.bot().chatAgent).toBe('codex')
    expect(env.bot().launch).toEqual({ model: 'gpt-5.4' })
    expect(env.agentChangedCalls).toHaveLength(1)
  })

  it('does not update bot.agent, bot.launch, or chatAgent on owner side chat or owner Slack thread switch', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      launch: { model: 'claude-opus-4-6' },
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const env = await createBotHarness(initial)
    const workspaceId = folderWorkspaceKey(initial.folderWorkspaceId)

    // Owner side chat switch only switches that chat; bot defaults stay unchanged.
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'owner-side-chat',
        provider: 'codex',
        options: { model: 'gpt-5.4' },
        location: { workspaceId }
      }),
      'claude'
    )
    expect(env.bot().agent).toBe('claude')
    expect(env.bot().launch).toEqual({ model: 'claude-opus-4-6' })
    expect(env.bot().chatAgent).toBe('claude')
    expect(env.agentChangedCalls).toHaveLength(0)

    // Owner Slack thread switch only switches that thread; bot defaults stay unchanged.
    await env.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'owner-slack-thread',
        provider: 'codex',
        options: { model: 'gpt-5.4' },
        location: { workspaceId }
      }),
      'claude'
    )
    expect(env.bot().agent).toBe('claude')
    expect(env.bot().launch).toEqual({ model: 'claude-opus-4-6' })
    expect(env.bot().chatAgent).toBe('claude')
    expect(env.agentChangedCalls).toHaveLength(0)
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

  it('records picked when a switch commits an accepted explicit permission pick', async () => {
    const { permissionMode: _pinned, ...base } = makeTestBot({
      id: 'bot-pick',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-pick',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const followedEnv = await createBotHarness({
      ...base,
      homePermissionFollowed: { 'owner-home': 'full-access' }
    })
    await followedEnv.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'owner-home',
        provider: 'codex',
        permissionMode: 'ask',
        location: { workspaceId: folderWorkspaceKey(base.folderWorkspaceId) }
      }),
      'claude',
      undefined,
      undefined,
      false
    )
    expect(followedEnv.bot().homePermissionFollowed).toEqual({ 'owner-home': 'picked' })

    const unrecordedEnv = await createBotHarness(base)
    await unrecordedEnv.wiring.onProviderSwitched(
      switchRecord({
        sessionId: 'owner-home',
        provider: 'codex',
        permissionMode: 'ask',
        location: { workspaceId: folderWorkspaceKey(base.folderWorkspaceId) }
      }),
      'claude',
      undefined,
      undefined,
      false
    )
    expect(unrecordedEnv.bot().homePermissionFollowed).toEqual({ 'owner-home': 'picked' })
  })

  it('catches and logs onProviderSwitched errors without failing the switch commit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'err-chat',
      restartable: true,
      hostDeps: {
        resolveSwitchAccountHome: async () => codexHome,
        onProviderSwitched: async () => {
          throw new Error('disk_full')
        }
      }
    })
    try {
      const sent = await rig.send('On Codex', undefined, {
        targetSelection: { agent: 'codex' }
      }).result
      expect(sent.ok).toBe(true)
      await eventually(() => {
        expect(rig.store.getRecord('err-chat')?.provider).toBe('codex')
        expect(warn).toHaveBeenCalledWith(
          '[agent-session] onProviderSwitched failed:',
          expect.any(Error)
        )
      })
    } finally {
      await rig.dispose()
    }
  })
})

describe('stale bot.agent and connector link.agent fixes', () => {
  it('treats forked bot chat after harness switch as rulesDelivered', async () => {
    const bot = makeTestBot({ id: 'bot-1', agent: 'codex', folderWorkspaceId: 'home-bot-1' })
    const launched = vi.fn()
    await botSessionInstructions(
      { launched, linkedSkillsLaunched: vi.fn() },
      [bot],
      {
        sessionId: 'forked-1',
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
        providerHandleChain: [],
        instructionsEachStart: false,
        forkedFrom: { sessionId: 'parent-1', itemId: 'item-1', childBoundary: { kind: 'start' } },
        providerSwitchedAtFence: 2
      },
      '/tmp/bot-home',
      null,
      { readText: async () => null }
    )
    expect(launched).toHaveBeenCalledWith(
      'forked-1',
      'bot-1',
      '/tmp/bot-home',
      expect.anything(),
      true,
      expect.objectContaining({ delivered: true }),
      false,
      undefined
    )
  })

  it('uses live session provider in botConversations, deliverBotRunResult, rejectedSendRefusal, and ConversationEvents', async () => {
    const bot = makeTestBot({ id: 'bot-1', agent: 'claude', folderWorkspaceId: 'home-bot-1' })
    const conv = botConversations({
      bots: { enabled: () => true, list: () => [bot] },
      ensureChat: async () => 'home-1',
      startSession: async () => 'side-1',
      sessionProvider: (id) => (id === 'home-1' ? 'codex' : undefined),
      botWork: { pullRequests: async () => [] },
      launchOptions: () => ({})
    })
    const opened = await conv.open(
      { kind: 'bot-chat', botId: 'bot-1' },
      { key: { source: 'slack', externalId: 'C1:1' } }
    )
    expect(opened.agent).toBe('codex')

    const runResult = await deliverBotRunResult(
      {
        sendToChat: async () => {},
        noteToChat: async () => {},
        homeOf: () => 'owner',
        postAsBot: () => null,
        cloudSignedOut: () => false,
        noteToRun: async () => {},
        replyInThread: () => null,
        turnForOf: async () => 'owner',
        sessionProvider: () => 'codex',
        notify: () => {}
      },
      {
        automation: {
          id: 'a1',
          name: 'Daily',
          dtstart: 0,
          bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'none' }
        },
        run: { id: 'r1', trigger: 'scheduled', createdAt: 0 },
        bot,
        target: { runsIn: 'chat', resultsTo: 'none' },
        sessionId: 'home-1',
        ended: {
          outcome: 'failure',
          message: '',
          refusal: { kind: 'notSignedIn' }
        }
      }
    )
    expect(runResult.error).toContain('Codex')

    const refusal = await rejectedSendRefusal(
      {
        journalReads: async () => ({ latestStop: async () => null }),
        deps: { store: { getConversation: () => ({ provider: 'codex' }) } }
      },
      { sessionId: 'home-1', agent: 'claude' },
      {
        submittedAt: 1,
        resolvedAt: 2,
        rejection: { kind: 'notSignedIn' }
      }
    )
    expect(refusal).toMatchObject({
      outcome: 'refused',
      failure: { category: 'signed_out', agentName: 'Codex' }
    })

    const link: ExternalConversationLink = {
      source: 'slack',
      externalId: 'C1:1',
      sessionId: 'home-1',
      agent: 'claude',
      paneKey: chatPaneKey('home-1'),
      createdAt: 1
    }
    const eventStore = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({ w1: { externalConversations: [link] } }),
      getFolderWorkspaces: () => [],
      setWorktreeMeta: () => {},
      updateFolderWorkspace: () => {}
    }
    const events = new ConversationEvents({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow link store stub for ConversationEvents snapshot test.
      store: eventStore as never,
      agentOf: (id) => (id === 'home-1' ? 'codex' : undefined),
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      pendingPrompt: () => null,
      pendingPrompts: () => [],
      promptStanding: () => 'unknown',
      onChatNews: () => () => {},
      chatTurnOrigin: () => 'local',
      chatTurnDelivered: () => false,
      chatTurnDelivery: () => undefined,
      chatTurnWaiting: () => false,
      runningTurnReported: () => false,
      workLinks: async () => [],
      workerActivities: async () => null,
      promptsAudience: () => false,
      turnOpener: () => null,
      ...HOST_CLOCK
    })
    const seen: unknown[] = []
    const unwatch = events.watch((event) => seen.push(event))
    unwatch()
    expect(seen[0]).toMatchObject({
      kind: 'snapshot',
      conversations: [expect.objectContaining({ paneKey: link.paneKey, agent: 'codex' })]
    })
  })
})
