import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionMessagePayload } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { BotController } from './bot-controller'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { makeTestBot } from './bot.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const tempDirs: string[] = []
const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const geminiHome = { variable: 'GEMINI_CLI_HOME', path: '/private-fixture/gemini' } as const

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function makeClaudeHomeBot(): Bot {
  return makeTestBot({
    id: 'bot-1',
    agent: 'claude',
    folderWorkspaceId: 'home-bot-1',
    chatSessionId: 'owner-home',
    chatAgent: 'claude'
  })
}

async function createBotHarness(
  initial: Bot,
  groupMemberBotId?: (sessionId: string) => string | undefined
) {
  const botsRoot = await mkdtemp(join(tmpdir(), 'orca-bot-follow-'))
  tempDirs.push(botsRoot)
  let savedBot: Bot = { ...initial, folder: initial.id }
  await writeBotHome(localBotHomeFilesystem, join(botsRoot, savedBot.id), savedBot)
  const agentChangedCalls: Bot[] = []
  let flushCount = 0
  const rootCalls: string[] = []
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
    flushPendingOrThrowAsync: async () => {
      flushCount += 1
    }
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
    groupMemberBotId,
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
    rootOfSession: (id) => {
      rootCalls.push(id)
      return rootBySession.get(id) ?? id
    }
  })
  return {
    botsRoot,
    bots,
    wiring,
    rootBySession,
    rootCalls,
    flushes: () => flushCount,
    agentChangedCalls,
    bot: () => savedBot
  }
}

function botLocation(folderWorkspaceId: string) {
  return {
    ...HOST_TEST_LOCATION,
    workspaceId: folderWorkspaceKey(folderWorkspaceId),
    workspaceKind: 'folder' as const
  }
}

async function sendMail(
  rig: QueuedMessageTestRig,
  sessionId: string,
  text: string,
  from: { kind: 'agent'; handle: string; type: 'worker_done' | 'status' }
) {
  const source: AgentMessageSource = {
    kind: 'agent',
    senders: [
      {
        party: {
          address: from.handle,
          terminalHandle: null,
          orcaSessionId: null
        },
        name: from.handle
      }
    ],
    orchestration: null
  }
  return rig.send(text, 'queue-if-active', {
    fence: rig.store.getConversation(sessionId)!.currentFence,
    from: source
  }).result
}

function trackDispatchedProviders(rig: QueuedMessageTestRig): string[] {
  const dispatchedProviders: string[] = []
  const origDispatch = rig.dispatch.getMockImplementation()
  rig.dispatch.mockImplementation(async (input) => {
    dispatchedProviders.push(rig.store.getRecord(input.sessionId)!.provider)
    if (origDispatch) {
      return origDispatch(input)
    }
    return {
      state: 'accepted',
      providerIdentity: {
        provider: 'claude',
        sessionId: input.sessionId,
        uuid: `item-${dispatchedProviders.length}`
      }
    }
  })
  return dispatchedProviders
}

describe('owner Home Chat follows saved bots.update({ agent }) in-place', () => {
  it('follows saved default on callback-first worker_done and ORCA:ITEMS mail with zero old-provider turns', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      await env.bots.update('bot-1', {
        agent: 'codex',
        launch: { model: 'gpt-5.4', options: { effort: 'high' } }
      })
      expect(env.bot().agent).toBe('codex')
      expect(env.bot().chatAgent).toBe('claude')

      const flushesBefore = env.flushes()
      const mail = await sendMail(rig, 'owner-home', 'Worker finished task', {
        kind: 'agent',
        handle: 'orca_session_id:worker-1',
        type: 'worker_done'
      })
      expect(mail.ok).toBe(true)

      await eventually(() => {
        expect(dispatchedProviders).toEqual(['codex'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('codex')
        expect(env.bot().chatAgent).toBe('codex')
      })
      expect(env.flushes()).toBeGreaterThan(flushesBefore)
      expect(rig.store.getRecord('owner-home')?.options).toEqual({
        model: 'gpt-5.4',
        effort: 'high'
      })
      expect(env.bot().chatSessionId).toBe('owner-home')
      expect(env.agentChangedCalls).toHaveLength(1)

      // Settle first turn, then verify ORCA:ITEMS mail after A -> B -> A round-trip follows back to claude.
      await rig.settleAccepted(rig.dispatch.mock.calls[0]![0].clientMessageId, 'codex-1')
      await env.bots.update('bot-1', { agent: 'claude' })
      expect(env.bot().agent).toBe('claude')
      expect(env.bot().chatAgent).toBe('codex')

      const itemMail = await sendMail(rig, 'owner-home', 'Item updated', {
        kind: 'agent',
        handle: BOT_ITEM_MAIL_SENDER,
        type: 'status'
      })
      expect(itemMail.ok).toBe(true)

      await eventually(() => {
        expect(dispatchedProviders).toEqual(['codex', 'claude'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
        expect(env.bot().chatAgent).toBe('claude')
      })
      expect(env.bot().chatSessionId).toBe('owner-home')
    } finally {
      await rig.dispose()
    }
  })

  it('does not cut off an active or paused turn, and switches prequeued mail before starting the next turn', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      // Start an active turn on claude.
      const activeId = await rig.workingSend()
      expect(dispatchedProviders).toEqual(['claude'])

      // Prequeue mail while active, then pause the bot and switch its saved default to codex.
      const queuedMail = await sendMail(rig, 'owner-home', 'Prequeued callback', {
        kind: 'agent',
        handle: 'orca_session_id:worker-2',
        type: 'worker_done'
      })
      expect(queuedMail.ok).toBe(true)
      await env.bots.update('bot-1', { paused: true, agent: 'codex' })

      // Active turn must remain on claude and must not be cut off.
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      expect(dispatchedProviders).toEqual(['claude'])

      // Complete the active claude turn and resume: prequeued mail must switch to codex with zero extra claude turns.
      await env.bots.update('bot-1', { paused: false })
      await rig.settleAccepted(activeId, 'turn-1')

      await eventually(() => {
        expect(dispatchedProviders).toEqual(['claude', 'codex'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('codex')
        expect(env.bot().chatAgent).toBe('codex')
      })
    } finally {
      await rig.dispose()
    }
  })

  it('follows saved default on /clear descendant of owner Home Chat', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    env.rootBySession.set('owner-home-cleared', 'owner-home')
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home-cleared',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    try {
      await env.bots.update('bot-1', { agent: 'codex' })
      const sent = await sendMail(rig, 'owner-home-cleared', 'After clear', {
        kind: 'agent',
        handle: 'orca_session_id:worker-3',
        type: 'worker_done'
      })
      expect(sent.ok).toBe(true)
      await eventually(() => {
        expect(rig.store.getRecord('owner-home-cleared')?.provider).toBe('codex')
        expect(env.bot().chatAgent).toBe('codex')
        expect(env.bot().chatSessionId).toBe('owner-home-cleared')
      })
    } finally {
      await rig.dispose()
    }
  })

  it('lets explicit/staged picks win and resumes default follow once a staged pick is canceled', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      await env.bots.update('bot-1', { agent: 'codex' })

      // Explicit pick for claude wins over derived default (codex).
      const explicit = await rig.send('Stay on Claude explicitly', undefined, {
        targetSelection: { agent: 'claude' }
      }).result
      expect(explicit.ok).toBe(true)
      await eventually(() => expect(dispatchedProviders).toEqual(['claude']))
      await rig.settleAccepted(rig.dispatch.mock.calls[0]![0].clientMessageId, 'explicit-1')
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')

      // Stage a pick, then cancel it (null); next targetless turn follows saved default (codex).
      const stageId = hostTestOperationId()
      const staged = await rig.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope(
            { targetSelection: { agent: 'codex' } },
            'agentSession.setTargetSelection',
            stageId
          ),
          sessionId: 'owner-home',
          expectedRuntimeFence: rig.store.getConversation('owner-home')!.currentFence
        },
        targetSelection: { agent: 'codex' }
      })
      expect(staged.ok).toBe(true)

      const cancelId = hostTestOperationId()
      const canceled = await rig.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope({ targetSelection: null }, 'agentSession.setTargetSelection', cancelId),
          sessionId: 'owner-home',
          expectedRuntimeFence: rig.store.getConversation('owner-home')!.currentFence
        },
        targetSelection: null
      })
      expect(canceled.ok).toBe(true)
      expect(rig.store.getRecord('owner-home')?.stagedTargetSelection).toBeUndefined()

      const follow = await sendMail(rig, 'owner-home', 'Targetless after cancel', {
        kind: 'agent',
        handle: 'orca_session_id:worker-4',
        type: 'worker_done'
      })
      expect(follow.ok).toBe(true)
      await eventually(() => {
        expect(dispatchedProviders).toEqual(['claude', 'codex'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('codex')
      })
    } finally {
      await rig.dispose()
    }
  })

  it('fails closed on account lookup failure, unavailable target, and unreadable record without charging the old provider', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    let unreadable = false
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => {
          if (target === 'codex') {
            throw new Error('Codex account unavailable')
          }
          return claudeHome
        },
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    rig.store.isSessionUnreadable = (id: string) => unreadable && id === 'owner-home'
    try {
      // 1. Account lookup failure fails closed.
      await env.bots.update('bot-1', { agent: 'codex' })
      const failedLookup = await sendMail(rig, 'owner-home', 'Should fail closed', {
        kind: 'agent',
        handle: 'orca_session_id:worker-5',
        type: 'worker_done'
      })
      expect(failedLookup.ok).toBe(true)
      await eventually(() => {
        expect(
          rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning('owner-home')
        ).toBe(false)
      })
      expect(rig.dispatch).not.toHaveBeenCalled()
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      expect(env.bot().chatAgent).toBe('claude')

      // 2. Unavailable target agent fails closed.
      await env.bots.update('bot-1', { agent: 'grok' })
      const unavailable = await sendMail(rig, 'owner-home', 'Unavailable agent', {
        kind: 'agent',
        handle: 'orca_session_id:worker-6',
        type: 'worker_done'
      })
      expect(unavailable.ok).toBe(true)
      await eventually(() => {
        expect(
          rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning('owner-home')
        ).toBe(false)
      })
      expect(rig.dispatch).not.toHaveBeenCalled()
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')

      // 3. Unreadable session record fails closed.
      await env.bots.update('bot-1', { agent: 'claude' })
      unreadable = true
      const sentUnreadable = await rig.send('Unreadable chat').result
      expect(sentUnreadable.ok).toBe(true)
      await eventually(() => {
        expect(
          rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning('owner-home')
        ).toBe(false)
      })
      expect(rig.dispatch).not.toHaveBeenCalled()
    } finally {
      await rig.dispose()
    }
  })

  it('does not write stale defaults back through #64993 and does not repoint a replaced Home', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)

    // Simulate a derived follow-switch committing codex while bot.agent has concurrently moved to gemini.
    await env.bots.update('bot-1', { agent: 'gemini', launch: { model: 'gemini-3-pro' } })
    env.agentChangedCalls.length = 0

    await env.wiring.onProviderSwitched(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onProviderSwitched reads only these record fields.
      {
        sessionId: 'owner-home',
        provider: 'codex',
        options: { model: 'gpt-5.4' },
        location: { workspaceId: folderWorkspaceKey(initial.folderWorkspaceId) }
      } as never,
      'claude',
      undefined,
      'default-follow'
    )
    // bot.agent and bot.launch must stay on gemini (no stale writeback), only chatAgent updates.
    expect(env.bot().agent).toBe('gemini')
    expect(env.bot().launch).toEqual({ model: 'gemini-3-pro' })
    expect(env.bot().chatAgent).toBe('codex')
    expect(env.agentChangedCalls).toHaveLength(0)

    // Replace the owner Home with a new root and verify an old derived completion cannot repoint it.
    await env.bots.setHome('bot-1', 'owner', { sessionId: 'owner-home-v2', agent: 'gemini' })
    await env.wiring.onProviderSwitched(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onProviderSwitched reads only these record fields.
      {
        sessionId: 'owner-home',
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey(initial.folderWorkspaceId) }
      } as never,
      'claude',
      undefined,
      'default-follow'
    )
    expect(env.bot().chatSessionId).toBe('owner-home-v2')
    expect(env.bot().chatAgent).toBe('gemini')
  })

  it('rechecks latest saved default after account lookup and preserves ambiguous legacy picks, teammate Homes, and side chats', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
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

    await env.bots.update('bot-1', { agent: 'codex' })

    // Teammate Home and side chat never derive a default switch.
    expect(
      env.wiring.resolveDefaultTargetSelection(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow record for resolver unit check.
        { sessionId: 'alice-home', provider: 'claude', location: { workspaceId } } as never
      )
    ).toBeUndefined()
    expect(
      env.wiring.resolveDefaultTargetSelection(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow record for resolver unit check.
        { sessionId: 'owner-side-chat', provider: 'claude', location: { workspaceId } } as never
      )
    ).toBeUndefined()

    // Ambiguous legacy manual pick (chatAgent='claude', live provider='gemini', bot.agent='codex') is preserved.
    expect(
      env.wiring.resolveDefaultTargetSelection(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow record for resolver unit check.
        { sessionId: 'owner-home', provider: 'gemini', location: { workspaceId } } as never
      )
    ).toBeUndefined()

    // Recheck after account lookup: if bot.agent reverts back to claude while codex lookup is in flight, stay on claude.
    let releaseLookup!: () => void
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve
    })
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => {
          if (target === 'codex') {
            await lookupGate
            return codexHome
          }
          return target === 'gemini' ? geminiHome : claudeHome
        },
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      const sent = await sendMail(rig, 'owner-home', 'Race during lookup', {
        kind: 'agent',
        handle: 'orca_session_id:worker-7',
        type: 'worker_done'
      })
      expect(sent.ok).toBe(true)

      // Owner switches bot.agent back to claude while codex lookup is still pending.
      await env.bots.update('bot-1', { agent: 'claude' })
      releaseLookup()

      await eventually(() => {
        expect(dispatchedProviders).toEqual(['claude'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      })
    } finally {
      await rig.dispose()
    }
  })

  it('does not reinterpret internal continuation turns as default-follow switches', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      await env.bots.update('bot-1', { agent: 'codex' })
      const clientOperationId = hostTestOperationId()
      const body = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'Continue after restart' }]
      }
      const res = await rig.host.send(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope({ body }, 'agentSession.send', clientOperationId),
          sessionId: 'owner-home',
          expectedRuntimeFence: rig.store.getConversation('owner-home')!.currentFence
        },
        body,
        continuation: true
      })
      expect(res.ok).toBe(true)
      await eventually(() => {
        expect(dispatchedProviders).toEqual(['claude'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      })
    } finally {
      await rig.dispose()
    }
  })

  it('follows saved default on a restarted/reopened owner Home Chat with zero old-provider turns, without old-provider startup options', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      const firstId = await rig.workingSend({
        carried: { model: 'claude-only-model' },
        optionsAgent: 'claude'
      })
      await rig.settleAccepted(firstId, 'before-restart')
      await rig.host.close('owner-home', 'evict')

      await env.bots.update('bot-1', { agent: 'codex' })
      const acquire = vi.spyOn(rig.adapter, 'acquire')
      const mail = await sendMail(rig, 'owner-home', 'After restart wake', {
        kind: 'agent',
        handle: 'orca_session_id:worker-8',
        type: 'worker_done'
      })
      expect(mail.ok).toBe(true)

      await eventually(() => {
        expect(dispatchedProviders).toEqual(['claude', 'codex'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('codex')
        expect(env.bot().chatAgent).toBe('codex')
      })
      const codexAcquire = acquire.mock.calls.find(
        ([attempt]) => attempt.identity.agent === 'codex'
      )
      expect(codexAcquire).toBeDefined()
      expect(codexAcquire?.[0].options).toBeUndefined()
    } finally {
      await rig.dispose()
    }
  })

  it('does not trigger default-follow on empty-turn connector retry or /compact, flushes chatAgent durably, and skips rootOfSession when in sync', async () => {
    const initial = makeClaudeHomeBot()
    const env = await createBotHarness(initial)
    const workspaceId = folderWorkspaceKey(initial.folderWorkspaceId)

    // Hot-path perf invariant: when chatAgent === bot.agent, resolveDefaultTargetSelection skips rootOfSession.
    env.rootCalls.length = 0
    expect(
      env.wiring.resolveDefaultTargetSelection(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow record for resolver unit check.
        { sessionId: 'owner-home', provider: 'claude', location: { workspaceId } } as never
      )
    ).toBeUndefined()
    expect(env.rootCalls).toHaveLength(0)

    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      await env.bots.update('bot-1', { agent: 'codex' })

      // Empty-turn connector retry (origin: 'connector' + connectorClaim) must NOT switch providers.
      const retryId = hostTestOperationId()
      const retryBody = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'Write the answer now.' }],
        origin: 'connector' as const,
        connectorClaim: { cutTurnId: 'turn-0', cutKind: 'restart' as const, origin: [] }
      }
      const retryRes = await rig.host.send(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope(
            { body: agentSessionMessagePayload(retryBody) },
            'agentSession.send',
            retryId
          ),
          sessionId: 'owner-home',
          expectedRuntimeFence: rig.store.getConversation('owner-home')!.currentFence
        },
        body: retryBody,
        continuation: true
      })
      expect(retryRes.ok).toBe(true)
      await eventually(() => {
        expect(dispatchedProviders).toEqual(['claude'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      })
      await rig.settleAccepted(retryId, 'retry-1')

      // User /compact command (body.command) must NOT switch providers before command handover.
      const compactId = hostTestOperationId()
      const compactBody = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: '/compact' }],
        command: { name: 'compact' as const }
      }
      const compactRes = await rig.host.send(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope(
            { body: agentSessionMessagePayload(compactBody) },
            'agentSession.send',
            compactId
          ),
          sessionId: 'owner-home',
          expectedRuntimeFence: rig.store.getConversation('owner-home')!.currentFence
        },
        body: compactBody,
        userSend: true
      })
      expect(compactRes.ok).toBe(true)
      await eventually(() => {
        expect(
          rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning('owner-home')
        ).toBe(false)
      })
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      expect(env.bot().chatAgent).toBe('claude')
    } finally {
      await rig.dispose()
    }
  })
})

it('uses the latest saved target for a queued room post without changing Home or the active turn', async () => {
  const sessionId = 'bot-group-member-reviewer'
  const bot = makeClaudeHomeBot()
  const env = await createBotHarness(bot, (id) => (id === sessionId ? bot.id : undefined))
  const rig = await createQueuedMessageTestRig({
    sessionId,
    agent: 'claude',
    location: botLocation(bot.folderWorkspaceId),
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: (input) => {
        if (input.identity.agent === 'codex' && input.options?.model !== 'gpt-5.4') {
          return Promise.reject(new Error('Cannot start Codex with a stale model'))
        }
        return adapter.acquire(input)
      }
    }),
    hostDeps: {
      resolveSwitchAccountHome: async () => codexHome,
      commitDefaultProviderSwitch: async (_, write) => {
        if (env.bot().launch?.model === 'gpt-5.3-codex') {
          await env.bots.update(bot.id, { agent: 'codex', launch: { model: 'gpt-5.4' } })
        }
        return write()
      },
      onProviderSwitched: env.wiring.onProviderSwitched,
      resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
    }
  })
  try {
    const active = await rig.workingSend()
    const post = await rig.send('Review the next change', 'queue-if-active', {
      internal: true,
      personsMessage: true,
      carried: { model: 'claude-sonnet-4-6' },
      optionsAgent: 'claude'
    }).result
    if (!post.ok || !('queued' in post.value)) {
      throw new Error('Expected the group post to queue behind the active turn')
    }
    const messageId = post.value.queued.messageId
    await env.bots.update(bot.id, { agent: 'codex', launch: { model: 'gpt-5.3-codex' } })
    expect(rig.store.getRecord(sessionId)?.provider).toBe('claude')
    await rig.settleAccepted(active, 'turn-1')
    let deliveredId = ''
    await eventually(async () => {
      const card = await rig.journal().queuedMessages.get(messageId)
      const sent =
        card?.state === 'dispatched' && card.consumedAs
          ? await rig.journal().reads.submission(card.consumedAs)
          : undefined
      if (sent?.handedOverAt === undefined) {
        throw new Error('Expected the queue card to reach the provider')
      }
      deliveredId = sent.clientMessageId
      expect(rig.store.getRecord(sessionId)).toMatchObject({
        provider: 'codex',
        options: { model: 'gpt-5.4' }
      })
    })
    await rig.settleAccepted(deliveredId, 'turn-2')
    const delivery = rig.host.collaboratorsForTests().conversationDelivery
    await eventually(() =>
      expect(delivery.hasPendingWake(sessionId) || delivery.loop.isRunning(sessionId)).toBe(false)
    )
    expect(env.bot()).toMatchObject({ chatSessionId: 'owner-home', chatAgent: 'claude' })
  } finally {
    await rig.dispose()
  }
})
