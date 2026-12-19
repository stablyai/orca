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

describe('closeBotChatForArchive', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let itemsStore: BotItemsStore | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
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
    const automations: Automation[] = []
    const itemWrites = new BotItemWriteRevisions()
    let linkedSessions = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    let lookSessions = new Set<string>()
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot], assertEnabled: () => {} },
      requireStore: () => ({
        getFolderWorkspaces: () => [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }],
        getBots: () => [bot],
        getBotsIncludingPending: () => [bot]
      }),
      chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
      chatTabPersonOf: () => 'owner' as const,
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
      setLinked: (ids: string[]) => {
        linkedSessions = new Set(ids)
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

    automations.push(makeAuto('auto-archive', bot.id, TASK_CHAT, true))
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

  it('admits only owner-workspace caller classes', async () => {
    const { bot, runtime } = await setup()
    const closeMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.close')!
    const params = { bot: bot.name, chatIds: [TASK_CHAT] }

    for (const caller of [
      { kind: 'local-cli' as const },
      { kind: 'desktop' as const },
      { kind: 'paired-device' as const, deviceId: 'owner-phone' }
    ]) {
      const answer = await closeMethod.handler(
        params,
        asStub<RpcContext>({
          runtime,
          caller,
          callerScope: { kind: 'host' },
          ...(caller.kind === 'paired-device' ? { pairedDeviceId: caller.deviceId } : {})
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
