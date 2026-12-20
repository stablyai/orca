import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { BOT_CHATS_METHODS, readBotChats } from '../runtime/rpc/methods/bots-chats'
import type { RpcContext } from '../runtime/rpc/core'
import { closeBotChatForArchive } from './bot-chat-archive-close'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsStore } from './bot-items-store'
import type { TabPerson } from './team-share/teammate-rules'
import {
  addOpenItem,
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  BOT_ACTOR,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeAuto,
  makeBot,
  TASK_CHAT
} from './bot-finished-chat-close.test-fixture'

vi.mock(
  '../runtime/agent-session/installation/structured-agent-session-host-refusal',
  async (importOriginal) => {
    const actual = await importOriginal<object>()
    return {
      ...actual,
      ensurePersistedStructuredAgentSessionHostUnlessRefused: async (
        ensure: () => Promise<unknown>
      ) => ensure()
    }
  }
)

describe('closeBotChatForArchive', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let itemsStore: BotItemsStore | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    itemsStore?.dispose()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = itemsStore = tmpDir = undefined
  })

  async function setup(sessionId: OrcaSessionId = TASK_CHAT) {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-archive-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({ sessionId, location: botLoc() }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
    )
    await r.host.setSessionTabVisibility(sessionId, true)
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    const bots = [bot]
    const automations: Automation[] = []
    const itemWrites = new BotItemWriteRevisions()
    let linkedSessions = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    let lookSessions = new Set<string>()
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => bots, assertEnabled: () => {} },
      requireStore: () => ({
        getFolderWorkspaces: () => [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }],
        getBots: () => [bot],
        getBotsIncludingPending: () => [bot]
      }),
      chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
      chatTabPersonOf: () => 'owner' as const,
      teammateListsChat: () => false,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      publishStructuredAgentSessionTab: async ({ sessionId: sid }: { sessionId: string }) => {
        await r.host.setSessionTabVisibility(sid, true)
      },
      focusLaunchedChatInHostWindow: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      listAutomations: () => automations,
      lookAround: {
        botOfLook: (id: string) => (lookSessions.has(id) ? bot.id : null),
        botOfTidyUp: () => null
      },
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (linkedSessions.has(id) ? { sessionId: id } : undefined)
      }),
      botItems: {
        itemWrites,
        existingStore: async () => asyncItemsRemote(store)
      }
    })
    return {
      rig: r,
      store,
      bot,
      runtime,
      automations,
      bots,
      tabPeople,
      setLinked: (ids: string[]) => {
        linkedSessions = new Set(ids)
      },
      setLook: (ids: string[]) => {
        lookSessions = new Set(ids)
      }
    }
  }

  it('archives without an item idempotently, hides only the default list, and retains journal history', async () => {
    const { rig: r, bot, runtime } = await setup()

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'closed'
    })
    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'already-closed'
    })

    expect((await readBotChats(runtime, bot, null)).map((chat) => chat.id)).not.toContain(TASK_CHAT)
    expect(
      (await readBotChats(runtime, bot, null, true)).find((chat) => chat.id === TASK_CHAT)
    ).toMatchObject({ closed: true })
    const history = await r.host.journalReads(TASK_CHAT)
    expect((await history.input({ kind: 'recoverable-submissions' })).submissions).toEqual([])
  })

  it('reports manual guards and mixed batch results independently', async () => {
    const { rig: r, store, bot, runtime, automations, setLinked } = await setup()

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'current'
    })
    expect(await closeBotChatForArchive(runtime, bot.id, HOME)).toEqual({
      chatId: HOME,
      status: 'refused',
      reason: 'home'
    })
    expect(await closeBotChatForArchive(runtime, bot.id, 'bot-group-member-room')).toEqual({
      chatId: 'bot-group-member-room',
      status: 'refused',
      reason: 'group'
    })

    setLinked([TASK_CHAT])
    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'linked'
    })
    setLinked([])

    automations.push(makeAuto('auto-archive', bot.id, TASK_CHAT, false))
    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'automation-linked'
    })
    automations.length = 0

    const unsubscribe = await r.host.subscribe({
      id: 'sub-archive',
      sessionId: TASK_CHAT,
      emit: () => {}
    })
    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'subscriber'
    })
    unsubscribe()

    const openUid = addOpenItem(store, bot.id, TASK_CHAT)
    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'open-items'
    })
    store.close(openUid, 'canceled', 'No longer needed', BOT_ACTOR, undefined)

    const activeSend = await r.workingSend()
    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'active'
    })
    await r.settleAccepted(activeSend, 'done')

    const closeMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.close')!
    const batch = await closeMethod.handler(
      {
        bot: bot.name,
        chatIds: [HOME, `chat:${formatOrcaSessionAddress(TASK_CHAT)}`, 'bot-group-member-room']
      },
      asStub<RpcContext>({ runtime, caller: { kind: 'local-cli' }, callerScope: { kind: 'host' } })
    )
    expect(batch).toEqual({
      bot: bot.name,
      results: [
        { chatId: HOME, status: 'refused', reason: 'home' },
        { chatId: TASK_CHAT, status: 'closed' },
        { chatId: 'bot-group-member-room', status: 'refused', reason: 'group' }
      ]
    })
  })

  it('treats an absent items store as no open items', async () => {
    const { bot, runtime } = await setup()
    vi.spyOn(runtime.botItems, 'existingStore').mockResolvedValue(null)

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'closed'
    })
  })

  it('does not report closed when durable tab retirement fails after the agent stops', async () => {
    const { rig: r, bot, runtime } = await setup()
    vi.spyOn(r.host, 'setSessionTabVisibility').mockRejectedValueOnce(new Error('write failed'))

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'uncertain'
    })
    expect(r.host.hasSession(TASK_CHAT)).toBe(false)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('tab')
  })

  it('initializes the lazy chat host once before a batch', async () => {
    const { bot, runtime } = await setup()
    const ensure = vi.spyOn(runtime, 'ensureStructuredAgentSessionHost')
    const closeMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.close')!

    await closeMethod.handler(
      { bot: bot.name, chatIds: [HOME, TASK_CHAT] },
      asStub<RpcContext>({ runtime, caller: { kind: 'local-cli' }, callerScope: { kind: 'host' } })
    )

    expect(ensure).toHaveBeenCalledTimes(1)
  })

  it('returns normalized per-ID refusals when host initialization fails', async () => {
    const { bot, runtime } = await setup()
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockRejectedValue(
      new Error('initialization failed')
    )
    const closeMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.close')!

    const answer = await closeMethod.handler(
      {
        bot: bot.name,
        chatIds: [`chat:${formatOrcaSessionAddress(TASK_CHAT)}`, HOME]
      },
      asStub<RpcContext>({ runtime, caller: { kind: 'local-cli' }, callerScope: { kind: 'host' } })
    )

    expect(answer).toEqual({
      bot: bot.name,
      results: [
        { chatId: TASK_CHAT, status: 'refused', reason: 'uncertain' },
        { chatId: HOME, status: 'refused', reason: 'uncertain' }
      ]
    })
  })

  it.each(['home', 'ownership', 'background-run'] as const)(
    'rechecks %s before admitting close',
    async (changed) => {
      const { store, bot, runtime, bots, setLook } = await setup()
      vi.spyOn(runtime.botItems, 'existingStore').mockImplementation(async () => {
        if (changed === 'home') {
          bots[0] = makeBot(TASK_CHAT)
        } else if (changed === 'ownership') {
          bots.length = 0
        } else {
          setLook([TASK_CHAT])
        }
        return asyncItemsRemote(store)
      })

      expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
        chatId: TASK_CHAT,
        status: 'refused',
        reason: 'active'
      })
      expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('tab')
    }
  )

  it('scopes a bot agent to its own bot while preserving owner CLI behavior', async () => {
    const { rig: r, bot, runtime, bots } = await setup()
    const other = { ...bot, id: 'bot-other', name: 'Other Bot', folderWorkspaceId: 'fw-other' }
    bots.push(other)
    setStructuredAgentSessionHost(null)
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockImplementation(async () => {
      setStructuredAgentSessionHost(r.host)
    })
    const closeMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.close')!
    const context = asStub<RpcContext>({
      runtime,
      caller: { kind: 'local-cli' },
      callerScope: { kind: 'host' }
    })

    await expect(
      closeMethod.handler({ bot: other.name, callerSessionId: HOME, chatIds: [TASK_CHAT] }, context)
    ).rejects.toThrow('A bot agent may only close its own bot’s chats.')

    expect(
      await closeMethod.handler(
        { bot: bot.name, callerSessionId: HOME, chatIds: [TASK_CHAT] },
        context
      )
    ).toMatchObject({ results: [{ chatId: TASK_CHAT, status: 'closed' }] })
  })

  it('rejects a read-only Look Around caller at the runtime boundary', async () => {
    const { bot, runtime, setLook } = await setup()
    setLook([TASK_CHAT])
    const closeMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.close')!

    await expect(
      closeMethod.handler(
        { bot: bot.name, callerSessionId: TASK_CHAT, chatIds: [HOME] },
        asStub<RpcContext>({
          runtime,
          caller: { kind: 'local-cli' },
          callerScope: { kind: 'host' }
        })
      )
    ).rejects.toThrow('Looking around can only read.')
  })

  it('preserves a teammate-held saved tab and returns a per-ID refusal', async () => {
    const { rig: r, bot, runtime, tabPeople } = await setup()
    tabPeople.set(TASK_CHAT, ['owner', 'teammate:finish-bot:acct-2'])

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'teammate-held'
    })
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('tab')
    expect(tabPeople.get(TASK_CHAT)).toEqual(['owner', 'teammate:finish-bot:acct-2'])
  })

  it('rechecks a teammate hold after the worker stops before retiring any tab', async () => {
    const { rig: r, bot, runtime } = await setup()
    let teammate = false
    vi.spyOn(runtime, 'chatTabPeople').mockImplementation(() =>
      teammate ? ['owner', 'teammate:finish-bot:acct-2'] : ['owner']
    )
    const closeChatTabs = vi.spyOn(runtime, 'closeChatTabs')
    const close = r.host.close
    vi.spyOn(r.host, 'close').mockImplementation(async (...args) => {
      const result = await close(...args)
      teammate = true
      return result
    })

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'uncertain'
    })
    expect(closeChatTabs).not.toHaveBeenCalled()
    expect(r.host.hasSession(TASK_CHAT)).toBe(false)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('tab')
  })

  it('falls back to the owner tab when the stamped teammate no longer holds one', async () => {
    const { bot, runtime } = await setup()
    vi.spyOn(runtime, 'chatTabPersonOf').mockReturnValue('teammate:finish-bot:acct-2')
    vi.spyOn(runtime, 'teammateListsChat').mockReturnValue(false)
    const closeChatTabs = vi.spyOn(runtime, 'closeChatTabs')

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'closed'
    })
    expect(closeChatTabs).toHaveBeenCalledWith({ people: ['owner'], sessionId: TASK_CHAT })
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('closed')
  })

  it('restores the owner tab and returns uncertain if a teammate hold appears during retirement', async () => {
    const { rig: r, bot, runtime } = await setup()
    let teammate = false
    vi.spyOn(runtime, 'chatTabPeople').mockImplementation(() =>
      teammate ? ['owner', 'teammate:finish-bot:acct-2'] : ['owner']
    )
    const setVisibility = r.host.setSessionTabVisibility
    vi.spyOn(r.host, 'setSessionTabVisibility').mockImplementation(async (...args) => {
      const result = await setVisibility(...args)
      if (args[1] === false) {
        teammate = true
      }
      return result
    })

    expect(await closeBotChatForArchive(runtime, bot.id, TASK_CHAT)).toEqual({
      chatId: TASK_CHAT,
      status: 'refused',
      reason: 'uncertain'
    })
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('tab')
    expect(teammate).toBe(true)
  })

  it('admits only owner-workspace caller classes', async () => {
    const { bot, runtime } = await setup()
    const closeMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.close')!
    const params = { bot: bot.name, chatIds: [TASK_CHAT] }

    for (const caller of [{ kind: 'local-cli' as const }, { kind: 'desktop' as const }]) {
      const answer = await closeMethod.handler(
        params,
        asStub<RpcContext>({
          runtime,
          caller,
          callerScope: { kind: 'host' }
        })
      )
      expect(answer.results[0]).toMatchObject({ chatId: TASK_CHAT })
    }

    for (const context of [
      {
        caller: { kind: 'paired-device' as const, deviceId: 'agent-phone', agent: true as const },
        callerScope: { kind: 'host' as const },
        pairedDeviceId: 'agent-phone'
      },
      {
        caller: { kind: 'paired-device' as const, deviceId: 'owner-credential-without-role' },
        callerScope: { kind: 'host' as const },
        pairedDeviceId: 'owner-credential-without-role'
      },
      {
        caller: { kind: 'desktop' as const },
        callerScope: { kind: 'bot-share' as const, botId: bot.id, accountId: 'mate' }
      }
    ]) {
      await expect(
        closeMethod.handler(params, asStub<RpcContext>({ runtime, ...context }))
      ).rejects.toThrow('Only the owner workspace closes bot chats.')
    }
  })
})
