import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { BotSchema } from '#shared/bots/core/bot-record-schemas'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { BotController } from './core/bot-controller'
import { localBotHomeFilesystem, writeBotHome } from './workspaces/bot-home'
import { botStructuredSessionWiring } from './chats/bot-structured-session-wiring'
import { createBotAgentFallback } from './bot-agent-fallback'
import { createBotProviderSwitchWiring } from './chats/bot-provider-switch-sync'
import { NO_BOT_CHAT_JOURNAL } from './turns/bot-turn-rows'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { makeTestBot } from './core/bot.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  pickAgentSessionOption,
  recordAgentSessionRanOptions
} from '../runtime/agent-session/records/agent-session-record-options'
import { DeletedChats } from '../native-chat/chat-deletion/deleted-chats'
import { HOST_TEST_LOCATION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const tempDirs: string[] = []

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

type StoreSettings = ReturnType<
  NonNullable<ReturnType<Parameters<typeof botStructuredSessionWiring>[0]['store']>['getSettings']>
>

async function createBotHarness(
  initial: Bot,
  settings: StoreSettings & { sharedFallbackAgents?: string[] } = {}
) {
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
    getSettings: () => settings,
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

describe('bot agent fallback on a usage limit', () => {
  const botOf = (extra: Partial<Bot> = {}) =>
    makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude',
      fallbackAgents: ['codex', 'gemini'],
      ...extra
    })
  const homeRecord = (provider: 'claude' | 'codex' | 'gemini', model?: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fallback reads only these record fields.
    ({
      sessionId: 'owner-home',
      provider,
      ...(model ? { options: { model } } : {}),
      location: { workspaceId: folderWorkspaceKey('home-bot-1') }
    }) as AgentSessionRecord
  const named = (...agents: string[]) => agents.map((agent) => ({ agent }))

  it('offers only the agents after the current one, and none to a paused or read-only chat', async () => {
    const env = await createBotHarness(botOf())
    const { candidates } = env.wiring.usageLimitProviderFallback!
    expect(candidates(homeRecord('claude'))).toEqual(named('codex', 'gemini'))
    expect(candidates(homeRecord('codex'))).toEqual(named('gemini'))
    expect(candidates(homeRecord('gemini'))).toEqual([])
    const paused = await createBotHarness(botOf({ paused: true }))
    expect(paused.wiring.usageLimitProviderFallback!.candidates(homeRecord('claude'))).toEqual([])
    const none = await createBotHarness(botOf({ fallbackAgents: undefined }))
    expect(none.wiring.usageLimitProviderFallback!.candidates(homeRecord('claude'))).toEqual([])
  })

  it('follows the host’s shared list in shared mode, skipping the primary, and none when off', async () => {
    const settings = { sharedFallbackAgents: ['claude', 'gemini', 'codex'] }
    const env = await createBotHarness(botOf({ fallbackAgents: undefined }), settings)
    const { candidates } = env.wiring.usageLimitProviderFallback!
    expect(candidates(homeRecord('claude'))).toEqual(named('gemini', 'codex'))
    expect(candidates(homeRecord('gemini'))).toEqual(named('codex'))
    settings.sharedFallbackAgents = []
    expect(candidates(homeRecord('claude'))).toEqual([])
    const off = await createBotHarness(botOf({ fallbackMode: 'off' }), {
      sharedFallbackAgents: ['codex']
    })
    expect(off.wiring.usageLimitProviderFallback!.candidates(homeRecord('claude'))).toEqual([])
  })

  it('offers another model of the chat’s own agent, by the model the chat runs on', async () => {
    const sonnet = { agent: 'claude', model: 'sonnet' } as const
    const settings = {
      sharedFallbackAgents: ['claude', 'codex'],
      sharedFallbackEntries: [{ agent: 'claude', model: 'opus', effort: 'high' }, sonnet, 'codex']
    }
    const env = await createBotHarness(botOf({ fallbackAgents: undefined }), settings)
    const { candidates } = env.wiring.usageLimitProviderFallback!
    expect(candidates(homeRecord('claude'))).toEqual([
      { agent: 'claude', model: 'opus', effort: 'high' },
      sonnet,
      { agent: 'codex' }
    ])
    const picked = (model: string) => ({
      ...homeRecord('claude', model),
      lastModelPick: { toModel: model, changedBy: { at: 1 } }
    })
    expect(candidates(picked('opus'))).toEqual([sonnet, { agent: 'codex' }])
    expect(candidates(picked('sonnet'))).toEqual(named('codex'))
  })

  it('counts a default model a person picked in the chat as the entry that names it', async () => {
    const env = await createBotHarness(
      botOf({
        fallbackAgents: ['codex', 'claude', 'gemini'],
        fallbackEntries: [
          { agent: 'codex' },
          { agent: 'claude', model: 'opus' },
          { agent: 'gemini' }
        ]
      }),
      { agentLaunchChoices: { claude: { model: 'opus' } } }
    )
    const { candidates } = env.wiring.usageLimitProviderFallback!
    const onDefault = homeRecord('claude', 'opus')
    expect(candidates(onDefault)).toEqual(named('codex', 'gemini'))
    const lastModelPick = { toModel: 'opus', changedBy: { at: 1 } }
    expect(candidates({ ...onDefault, lastModelPick })).toEqual(named('gemini'))
  })

  it('continues the same chat on the next agent, records it, and keeps the primary agent', async () => {
    const env = await createBotHarness(botOf())
    const location = {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('home-bot-1'),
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
      const { id, result } = rig.send('Continue where you left off.', undefined, {
        targetSelection: { agent: 'codex' }
      })
      env.wiring.usageLimitProviderFallback!.begin('owner-home', { agent: 'codex' }, id)
      expect((await result).ok).toBe(true)
      await eventually(() => {
        expect(rig.store.getRecord('owner-home')?.provider).toBe('codex')
        expect(env.bot().lastFallback).toMatchObject({
          from: 'claude',
          to: 'codex',
          sessionId: 'owner-home'
        })
      })
      expect(rig.store.getRecord('owner-home')?.sessionId).toBe('owner-home')
      const switchedAtFence = rig.store.getRecord('owner-home')?.providerSwitchedAtFence
      expect(switchedAtFence).toBeTypeOf('number')
      expect(env.bot().fallbackHolds).toMatchObject([
        { entry: { agent: 'codex' }, switchedAtFence }
      ])
      expect(env.bot().agent).toBe('claude')
      expect(env.bot().chatAgent).toBe('claude')
      expect(env.bot().fallbackAgents).toEqual(['codex', 'gemini'])
      expect(env.agentChangedCalls).toHaveLength(0)
    } finally {
      await rig.dispose()
    }
  })

  const fakeFallback = (now: () => number = () => 7, extra: Partial<Bot> = {}) => {
    const updates: unknown[] = []
    let bot = botOf(extra)
    const agentFallback = createBotAgentFallback({
      botOfRecord: () => bot,
      bots: {
        update: async (_id, edit) => {
          const patch = (typeof edit === 'function' ? edit(bot) : edit) ?? {}
          bot = applyBotUpdates(bot, patch)
          updates.push(patch.lastFallback)
          return bot
        },
        agentChanges: () => 0
      },
      now
    })
    return { agentFallback, updates, bot: () => bot }
  }

  it('never moves a chat started as a worker in the bot’s home, which follows the worker list', () => {
    const candidates = (isWorker: boolean) =>
      createBotAgentFallback({
        botOfRecord: () => botOf(),
        bots: { update: async () => botOf(), agentChanges: () => 0 },
        isWorker: () => isWorker
      }).fallback.candidates(homeRecord('claude'))
    expect(candidates(false).map(({ agent }) => agent)).toContain('codex')
    expect(candidates(true)).toEqual([])
  })

  it('records a move to another model of the same agent once its send is taken', async () => {
    const { agentFallback, updates } = fakeFallback()
    const opus = { agent: 'claude', model: 'opus', effort: 'high' } as const
    agentFallback.fallback.begin('owner-home', { agent: 'claude', model: 'sonnet' }, 'move', opus)
    agentFallback.fallback.sent!(homeRecord('claude', 'opus'), 'move')
    await eventually(() =>
      expect(updates).toEqual([
        {
          from: 'claude',
          to: 'claude',
          at: 7,
          sessionId: 'owner-home',
          fromModel: 'opus',
          fromEffort: 'high',
          toModel: 'sonnet'
        }
      ])
    )
  })

  it('records a move to another agent once, when its switch commits', async () => {
    const { agentFallback, updates } = fakeFallback()
    const from = { agent: 'claude', model: 'opus' } as const
    agentFallback.fallback.begin('owner-home', { agent: 'codex' }, 'move', from)
    agentFallback.fallback.sent!(homeRecord('claude', 'opus'), 'move')
    expect(updates).toEqual([])
    expect(await agentFallback.switched(homeRecord('codex'), 'claude', 'move')).toBe(true)
    agentFallback.fallback.sent!(homeRecord('claude', 'opus'), 'move')
    expect(updates).toEqual([
      { from: 'claude', to: 'codex', at: 7, sessionId: 'owner-home', fromModel: 'opus' }
    ])
  })

  it('claims only the switch its own send commits, however late it lands', async () => {
    let now = 0
    const { agentFallback, updates } = fakeFallback(() => now)
    agentFallback.fallback.begin('owner-home', { agent: 'codex' }, 'fallback-send')
    expect(await agentFallback.switched(homeRecord('codex'), 'claude', 'person-send')).toBe(false)
    now += 60 * 60_000
    expect(await agentFallback.switched(homeRecord('codex'), 'claude', 'fallback-send')).toBe(true)
    expect(updates).toEqual([{ from: 'claude', to: 'codex', at: now, sessionId: 'owner-home' }])
  })

  it('claims each of two overlapping moves of one chat by its own send', async () => {
    const { agentFallback, updates } = fakeFallback()
    agentFallback.fallback.begin('owner-home', { agent: 'codex' }, 'first')
    agentFallback.fallback.begin('owner-home', { agent: 'gemini' }, 'second')
    expect(await agentFallback.switched(homeRecord('codex'), 'claude', 'first')).toBe(true)
    expect(await agentFallback.switched(homeRecord('gemini'), 'codex', 'second')).toBe(true)
    expect(updates).toMatchObject([{ to: 'codex' }, { to: 'gemini' }])
  })

  it('claims a custom primary’s move, which the last-fallback note cannot name', async () => {
    const { agentFallback, updates, bot } = fakeFallback(() => 7, { agent: 'acp:custom' })
    agentFallback.fallback.begin('owner-home', { agent: 'codex' }, 'move')
    expect(await agentFallback.switched(homeRecord('codex'), 'acp:custom', 'move')).toBe(true)
    expect(updates).toEqual([undefined])
    expect(bot().fallbackHolds).toEqual([
      {
        sessionId: 'owner-home',
        botAgent: 'acp:custom',
        to: 'codex',
        entry: { agent: 'codex' }
      }
    ])
  })

  it('keeps a room chat on its fallback agent, over restarts, until the owner changes the bot’s agent', async () => {
    const env = await createBotHarness(botOf())
    const restart = () =>
      createBotProviderSwitchWiring({
        botOfRecord: () => env.bot(),
        bots: env.bots,
        getSettings: () => ({}),
        groupMemberBotId: () => 'bot-1'
      })
    const seat = (provider: 'claude' | 'codex') =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only these record fields.
      ({ sessionId: 'bot-group-member-room', provider }) as AgentSessionRecord
    const wiring = restart()
    expect(wiring.resolveDefaultTargetSelection(seat('codex'))).toMatchObject({ agent: 'claude' })
    wiring.usageLimitProviderFallback.begin('bot-group-member-room', { agent: 'codex' }, 'move')
    await wiring.onProviderSwitched(seat('codex'), 'claude', undefined, undefined, 'move')
    expect(wiring.resolveDefaultTargetSelection(seat('codex'))).toBeUndefined()
    expect(restart().resolveDefaultTargetSelection(seat('codex'))).toBeUndefined()
    await env.bots.update('bot-1', { agent: 'gemini' })
    expect(restart().resolveDefaultTargetSelection(seat('codex'))).toMatchObject({
      agent: 'gemini'
    })
    // Picking the first agent again is a new choice; it does not bring the old hold back.
    await env.bots.update('bot-1', { agent: 'claude' })
    expect(restart().resolveDefaultTargetSelection(seat('codex'))).toMatchObject({
      agent: 'claude'
    })
  })

  const roomSeat = (provider: 'claude' | 'codex') =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only these record fields.
    ({ sessionId: 'bot-group-member-room', provider }) as AgentSessionRecord
  const roomWiring = async () => {
    const env = await createBotHarness(botOf())
    const wiring = createBotProviderSwitchWiring({
      botOfRecord: () => env.bot(),
      bots: env.bots,
      getSettings: () => ({}),
      groupMemberBotId: () => 'bot-1'
    })
    const moveToCodex = () => {
      wiring.usageLimitProviderFallback.begin('bot-group-member-room', { agent: 'codex' }, 'move')
      return wiring.onProviderSwitched(roomSeat('codex'), 'claude', undefined, undefined, 'move')
    }
    return { env, wiring, moveToCodex }
  }

  it('keeps a room chat where it moved while its bot cannot be saved, and saves that later', async () => {
    const { env, wiring, moveToCodex } = await roomWiring()
    const save = vi.spyOn(env.bots, 'update').mockRejectedValueOnce(new Error('disk full'))
    await expect(moveToCodex()).rejects.toThrow('disk full')
    save.mockRestore()
    expect(env.bot().fallbackHolds).toBeUndefined()
    expect(wiring.resolveDefaultTargetSelection(roomSeat('codex'))).toBeUndefined()
    wiring.usageLimitProviderFallback.begin('owner-home', { agent: 'codex' }, 'next')
    await wiring.onProviderSwitched(homeRecord('codex'), 'claude', undefined, undefined, 'next')
    expect(env.bot().fallbackHolds?.map((hold) => hold.sessionId)).toEqual([
      'bot-group-member-room',
      'owner-home'
    ])
  })

  it('forgets only released holds and those of deleted chats once many chats moved', async () => {
    const { env, moveToCodex } = await roomWiring()
    const hold = (sessionId: string) => ({ sessionId, botAgent: 'claude', to: 'codex' }) as const
    const active = Array.from({ length: 200 }, (_, index) => hold(`active-${index}`))
    await env.bots.update('bot-1', () => ({
      fallbackHolds: [
        ...active,
        { ...hold('released'), released: true },
        { ...hold('not-followed'), released: true },
        hold('deleted')
      ]
    }))
    const deletedChats = new DeletedChats([
      { chatId: 'deleted', sessionIds: ['deleted'], conversations: [] }
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring reads only these store fields.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          deletedChats,
          getRecord: (id: string) => (id === 'not-followed' ? { provider: 'codex' } : undefined)
        }
      }
    } as never)
    await moveToCodex()
    expect(env.bot().fallbackHolds).toEqual([
      ...active,
      { ...hold('not-followed'), released: true },
      { ...hold('bot-group-member-room'), entry: { agent: 'codex' } }
    ])
  })

  it('follows an agent the owner picked and restored while the move was being saved', async () => {
    const { env, wiring, moveToCodex } = await roomWiring()
    const edits = [
      env.bots.update('bot-1', { agent: 'gemini' }),
      env.bots.update('bot-1', { agent: 'claude' })
    ]
    await Promise.all([moveToCodex(), ...edits])
    expect(env.bot().fallbackHolds).toMatchObject([{ released: true }])
    expect(wiring.resolveDefaultTargetSelection(roomSeat('codex'))).toMatchObject({
      agent: 'claude'
    })
  })

  it('keeps each move a limit made across a restart, so a run on its turn still follows it', async () => {
    let bot = botOf()
    const wire = () =>
      createBotProviderSwitchWiring({
        botOfRecord: () => bot,
        bots: {
          setHome: async () => bot,
          update: async (_id, edit) => {
            const patch = typeof edit === 'function' ? edit(bot) : edit
            // As the bot store saves and reads it back.
            bot = BotSchema.parse({ ...bot, fallbackHolds: patch?.fallbackHolds })
            return bot
          },
          agentChanges: () => 0
        },
        getSettings: () => ({}),
        groupMemberBotId: () => 'bot-1'
      })
    const wiring = wire()
    const seat = (provider: 'claude' | 'codex' | 'gemini') =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fallback reads only these record fields.
      ({ sessionId: 'bot-group-member-room', provider }) as AgentSessionRecord
    const move = async (to: 'codex' | 'gemini', from: string, id: string, turn: string) => {
      wiring.usageLimitProviderFallback.begin(
        seat('claude').sessionId,
        { agent: to },
        id,
        undefined,
        turn
      )
      await wiring.onProviderSwitched(seat(to), from, undefined, undefined, id)
    }
    await move('codex', 'claude', 'move-1', 'turn-1')
    await move('gemini', 'codex', 'move-2', 'turn-2')
    const restarted = wire().usageLimitProviderFallback
    expect(restarted.movedOn?.(seat('gemini'), 'turn-1')).toBe('move-1')
    expect(restarted.movedOn?.(seat('gemini'), 'turn-2')).toBe('move-2')
    expect(restarted.movedOn?.(seat('gemini'), 'turn-3')).toBeUndefined()
  })

  const placed = (bot: Bot, settings: object = {}) => {
    let saved = bot
    const edit = (patch: object) => (saved = BotSchema.parse({ ...saved, ...patch }))
    const { fallback, switched } = createBotAgentFallback({
      botOfRecord: () => saved,
      bots: {
        update: async (_id, change) =>
          edit((typeof change === 'function' ? change(saved) : change) ?? {}),
        agentChanges: () => 0
      },
      getSettings: () => settings
    })
    return { fallback, switched, edit, bot: () => saved }
  }

  it('starts a chat that never moved at the top of the order after the default model changed', () => {
    const bot = botOf({
      fallbackAgents: ['claude', 'codex'],
      fallbackEntries: [
        { agent: 'claude', model: 'opus' },
        { agent: 'claude', model: 'sonnet' },
        { agent: 'codex' }
      ]
    })
    const { candidates } = placed(bot, {
      agentLaunchChoices: { claude: { model: 'opus' } }
    }).fallback
    const startedOnSonnet = homeRecord('claude', 'sonnet')
    expect(candidates(startedOnSonnet)).toEqual([
      { agent: 'claude', model: 'opus' },
      { agent: 'codex' }
    ])
    // Someone who picked Sonnet put the chat on that entry.
    const lastModelPick = { toModel: 'sonnet', changedBy: { at: 1 } }
    expect(candidates({ ...startedOnSonnet, lastModelPick })).toEqual(named('codex'))
  })

  it('goes on from the entry whose effort a person picked in a chat that never moved', () => {
    const low = { agent: 'claude', model: 'opus', effort: 'low' } as const
    const { candidates } = placed(
      botOf({
        fallbackAgents: ['codex', 'claude', 'gemini'],
        fallbackEntries: [{ agent: 'codex' }, low, { agent: 'gemini' }]
      }),
      { agentLaunchChoices: { claude: { model: 'opus' } } }
    ).fallback
    const on = (effort: string) => ({
      ...homeRecord('claude'),
      options: { model: 'opus', effort }
    })
    expect(candidates({ ...on('low'), effortPicked: true })).toEqual(named('gemini'))
    // An effort that was only reported, or that no entry names, leaves the chat where it started.
    expect(candidates(on('low'))).toEqual(named('codex', 'gemini'))
    expect(candidates({ ...on('high'), effortPicked: true })).toEqual(named('codex', 'gemini'))
  })

  it('goes on from the entry a chat moved to, whatever model it reports, over restarts and edits', async () => {
    const sonnet = { agent: 'claude', model: 'sonnet' } as const
    const before = placed(
      botOf({
        agent: 'codex',
        fallbackAgents: ['claude', 'gemini'],
        fallbackEntries: [{ agent: 'claude' }, { agent: 'gemini' }, sonnet]
      })
    )
    const moved = { ...homeRecord('claude'), providerSwitchedAtFence: 4 }
    before.fallback.begin('owner-home', { agent: 'claude' }, 'move')
    expect(await before.switched(moved, 'codex', 'move')).toBe(true)
    // As after a restart.
    const after = placed(before.bot())
    const { candidates } = after.fallback
    const reported = { ...moved, options: { model: 'sonnet' } }
    expect(candidates(reported)).toEqual(named('gemini'))
    // A later pick of a model or an agent is the chat's new place.
    const lastModelPick = { toModel: 'sonnet', changedBy: { at: 9 } }
    expect(candidates({ ...reported, lastModelPick })).toEqual([])
    expect(candidates({ ...reported, providerSwitchedAtFence: 5 })).toEqual([])
    // A reordered list goes on after that entry; one without it, from the model the chat runs.
    after.edit({
      fallbackAgents: ['claude', 'gemini', 'grok'],
      fallbackEntries: [sonnet, { agent: 'gemini' }, { agent: 'claude' }, { agent: 'grok' }]
    })
    expect(candidates(reported)).toEqual(named('grok'))
    after.edit({ fallbackEntries: [sonnet, { agent: 'gemini' }, { agent: 'grok' }] })
    expect(candidates(reported)).toEqual(named('gemini', 'grok'))
    // So does a move saved before places were.
    const { entry: _entry, switchedAtFence: _fence, ...old } = before.bot().fallbackHolds![0]!
    expect(placed({ ...before.bot(), fallbackHolds: [old] }).fallback.candidates(reported)).toEqual(
      []
    )
  })

  it.each(['high', undefined])(
    'finds a chat moved to an entry with effort %s by the effort a person picked since',
    async (effort) => {
      const opus = { agent: 'claude', model: 'opus' } as const
      const moved = { ...opus, ...(effort ? { effort } : {}) }
      const { fallback, switched } = placed(
        botOf({
          agent: 'gemini',
          fallbackAgents: ['claude', 'codex', 'grok'],
          fallbackEntries: [
            moved,
            { agent: 'codex' },
            { ...opus, effort: 'low' },
            { agent: 'grok' }
          ]
        })
      )
      const at = { sessionId: 'owner-home', fence: 4, models: undefined, now: 9 }
      const record = {
        ...homeRecord('claude'),
        providerSwitchedAtFence: 4,
        options: { model: 'opus', ...(effort ? { effort } : {}) },
        lease: agentSessionLeaseFixture({
          runtimeFence: 4,
          claimStatus: 'released',
          ownerProcess: null
        })
      }
      fallback.begin('owner-home', moved, 'move')
      expect(await switched(record, 'gemini', 'move')).toBe(true)
      // An effort its agent only reported is no pick.
      const ran = { ...at, model: 'opus', options: { effort: 'low' } }
      const reported = recordAgentSessionRanOptions(record, ran)
      expect(fallback.candidates(reported)).toEqual(named('codex', 'grok'))
      const picked = pickAgentSessionOption(reported, { ...at, key: 'effort', value: 'low' })
      expect(fallback.candidates(picked)).toEqual(named('grok'))
    }
  )

  it('moves a run on an agent its automation pins only when the automation opts in', () => {
    const bot = botOf()
    const pinned: AutomationBotTarget = {
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      agentSetup: { agent: 'grok' }
    }
    let target: AutomationBotTarget | undefined = pinned
    const { candidates } = createBotAgentFallback({
      botOfRecord: () => bot,
      bots: { update: async () => bot, agentChanges: () => 0 },
      automationTargetOf: (sessionId) => (sessionId === 'owner-home' ? target : undefined)
    }).fallback
    const runOn = (provider: AgentSessionRecord['provider']): AgentSessionRecord => ({
      ...homeRecord('claude'),
      provider
    })
    expect(candidates(runOn('grok'))).toEqual([])
    expect(candidates(runOn('codex'))).toEqual([])
    target = { ...pinned, useBotFallback: true }
    expect(candidates(runOn('grok'))).toEqual(named('codex', 'gemini'))
    expect(candidates(runOn('codex'))).toEqual(named('gemini'))
    // A pin already in the bot's order moves on from there, never back to an earlier agent.
    target = { ...pinned, agentSetup: { agent: 'gemini' }, useBotFallback: true }
    expect(candidates(runOn('gemini'))).toEqual([])
    // So does a pinned model that is also the host's default one.
    const claudeBot = makeTestBot({
      ...bot,
      fallbackMode: 'own',
      fallbackAgents: ['codex', 'claude', 'gemini'],
      fallbackEntries: [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }, { agent: 'gemini' }]
    })
    const onDefault = createBotAgentFallback({
      botOfRecord: () => claudeBot,
      bots: { update: async () => claudeBot, agentChanges: () => 0 },
      getSettings: () => ({ agentLaunchChoices: { claude: { model: 'opus' } } }),
      automationTargetOf: () => ({
        ...pinned,
        agentSetup: { agent: 'claude', launch: { model: 'opus' } },
        useBotFallback: true
      })
    }).fallback
    expect(onDefault.candidates({ ...homeRecord('claude'), options: { model: 'opus' } })).toEqual(
      named('gemini')
    )
    // Its automation deleted mid-run: only a run on the bot's own agent still moves.
    const deleted = createBotAgentFallback({
      botOfRecord: () => bot,
      bots: { update: async () => bot, agentChanges: () => 0 },
      automationTargetOf: () => 'deleted'
    }).fallback
    expect(deleted.candidates(runOn('grok'))).toEqual([])
    expect(deleted.candidates(runOn('claude'))).toEqual(named('codex', 'gemini'))
    // A run on the bot's own agent follows the bot's list whatever the flag says.
    target = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
    expect(candidates(runOn('claude'))).toEqual(named('codex', 'gemini'))
  })
})
