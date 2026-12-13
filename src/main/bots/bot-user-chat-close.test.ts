import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isUsageLimitChatOpen } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  CREATE_TEST_CALLER,
  createTestParams
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { captureStructuredSessionSurface } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { closeCapturedStructuredSession } from '../runtime/agent-session/lifecycle/structured-session-captured-close'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_CHATS_METHODS, botChatRecordEmpty } from '../runtime/rpc/methods/bots-chats'
import { STRUCTURED_AGENT_SESSION_CLOSE_METHOD } from '../runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-close-method'
import { closeFinishedBotChat } from './bot-finished-chat-close'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsStore } from './bot-items-store'
import type { TabPerson } from './team-share/teammate-rules'
import {
  addOpenItem,
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeAuto,
  makeBot,
  NO_TASK_CHAT,
  TASK_CHAT
} from './bot-finished-chat-close.test-fixture'

const botsChatsMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats')!
const botsChatsOpenMethod = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats.open')!

describe('user close of bot chats', () => {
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
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-user-bot-close-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId,
      location: botLoc(),
      restartable: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
    )
    const taskEvents = r.providerEvents()
    await r.host.setSessionTabVisibility(sessionId, true)
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    const automations: Automation[] = []
    const itemWrites = new BotItemWriteRevisions()
    let linkedSessions = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      answerLayoutWrite: async <T extends object>(request: () => Promise<T>) => ({
        ...(await request()),
        frameSeq: 1
      }),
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
        botOfLook: () => null,
        botOfTidyUp: () => null,
        get: () => ({ runs: [], suggestions: [], dismissals: [], tidyUp: { runs: [] } })
      },
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (linkedSessions.has(id) ? { sessionId: id } : undefined)
      }),
      botItems: {
        itemWrites,
        existingStore: async () => asyncItemsRemote(store)
      }
    })
    const rpcContext = asStub<RpcContext>({ runtime })
    const listChats = async (all = false) =>
      asStub<{ chats: { id: string; closed: boolean; reason?: string }[] }>(
        await botsChatsMethod.handler({ botId: bot.id, all }, rpcContext)
      ).chats
    const closeViaTab = (id: OrcaSessionId = sessionId) => {
      const surface = captureStructuredSessionSurface(r.host, id, runtime)
      return closeCapturedStructuredSession(r.host, id, 'user-close', surface, runtime)
    }
    const closeViaRpc = (id: OrcaSessionId = sessionId) =>
      STRUCTURED_AGENT_SESSION_CLOSE_METHOD.handler({ sessionId: id }, rpcContext)
    return {
      rig: r,
      taskEvents,
      db: d,
      store,
      bot,
      runtime,
      rpcContext,
      automations,
      tabPeople,
      listChats,
      closeViaTab,
      closeViaRpc,
      setLinked: (ids: string[]) => {
        linkedSessions = new Set(ids)
      }
    }
  }

  const placeOf = (id: OrcaSessionId) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)

  it('closes an idle finished bot side chat on tab close, stops its provider process, stays closed across restart, and reopens with history', async () => {
    const s = await setup()
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)

    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)

    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(false)
    expect(placeOf(TASK_CHAT)).toBe('closed')
    expect((await s.listChats(false)).some((chat) => chat.id === TASK_CHAT)).toBe(false)
    expect((await s.listChats(true)).find((chat) => chat.id === TASK_CHAT)).toMatchObject({
      id: TASK_CHAT,
      closed: true,
      reason: 'ended'
    })

    await s.rig.quitRestartHostProcess()
    setStructuredAgentSessionHost(s.rig.host)
    expect(placeOf(TASK_CHAT)).toBe('closed')
    expect((await s.listChats(false)).some((chat) => chat.id === TASK_CHAT)).toBe(false)

    await botsChatsOpenMethod.handler({ bot: s.bot.name, chatId: TASK_CHAT }, s.rpcContext)
    expect(placeOf(TASK_CHAT)).toBe('tab')
    expect((await s.listChats(false)).some((chat) => chat.id === TASK_CHAT)).toBe(true)
  })

  it('closes an idle bot side chat via agentSession.close, including one already held in background', async () => {
    const s = await setup()
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    expect(placeOf(TASK_CHAT)).toBe('background')
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)

    expect(await s.closeViaRpc(TASK_CHAT)).toMatchObject({ ok: true })

    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(false)
    expect(placeOf(TASK_CHAT)).toBe('closed')
    expect((await s.listChats(false)).some((chat) => chat.id === TASK_CHAT)).toBe(false)
  })

  it('keeps a bot side chat running in background when a turn is in flight', async () => {
    const s = await setup()
    await s.rig.workingSend({ fence: s.rig.store.getRecord(TASK_CHAT)!.lease.runtimeFence })
    await eventually(() => expect(s.rig.host.readStatusSummary(TASK_CHAT)?.status).toBe('working'))

    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)

    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(s.rig.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    expect(placeOf(TASK_CHAT)).toBe('background')
    expect((await s.listChats(false)).some((chat) => chat.id === TASK_CHAT)).toBe(true)
  })

  it('keeps a bot side chat in background when stopped by a usage limit waiting to continue', async () => {
    const s = await setup()
    const { journal } = await s.rig.host.conversation(TASK_CHAT)
    const fence = s.rig.store.getRecord(TASK_CHAT)!.lease.runtimeFence
    await appendUsageLimitedTurn(journal, { fence, resetsAt: HOST_TEST_NOW + 60 * 60_000 })
    s.rig.host.collaboratorsForTests().clientDelivery.publishStatus(TASK_CHAT)
    await eventually(() =>
      expect(s.rig.host.readStatusSummary(TASK_CHAT)?.usageLimitContinue).toBeDefined()
    )
    expect(s.rig.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle')

    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)

    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
    expect(isUsageLimitChatOpen(s.rig.store, TASK_CHAT)).toBe(true)
  })

  it('keeps a bot side chat in background when an open question is awaiting an answer', async () => {
    const s = await setup()
    const turn = {
      provider: 'codex' as const,
      threadId: HOST_TEST_THREAD,
      turnId: 'turn-question-1',
      ordinal: 1
    }
    const events = s.taskEvents
    events.appendItem(
      turn,
      { kind: 'turn', turnId: turn.turnId, state: 'completed' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    events.appendItem(
      { ...turn, ordinal: 2 },
      {
        kind: 'question',
        question: 'Proceed with deploy?',
        options: [{ id: 'yes', label: 'Yes' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
    await s.rig.host.flushStreamedEvents(TASK_CHAT)
    await eventually(() =>
      expect(s.rig.host.readStatusSummary(TASK_CHAT)?.status).toBe('attention')
    )

    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)

    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
  })

  it('keeps an empty bot side chat in background so a later start can reuse it', async () => {
    const s = await setup()
    expect(
      await s.rig.host.create(
        CREATE_TEST_CALLER,
        createTestParams(undefined, { location: botLoc() }, NO_TASK_CHAT)
      )
    ).toMatchObject({ ok: true })
    await s.rig.host.setSessionTabVisibility(NO_TASK_CHAT, true)
    expect(botChatRecordEmpty(s.rig.store.getConversation(NO_TASK_CHAT)!)).toBe(true)

    expect(await s.closeViaTab(NO_TASK_CHAT)).toBe(true)

    expect(placeOf(NO_TASK_CHAT)).toBe('background')
    expect(s.rig.store.isSessionInBackground(NO_TASK_CHAT)).toBe(true)
  })

  it('returns false from closeFinishedBotChat when retiring the closed host tab fails to persist', async () => {
    const s = await setup()
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    vi.spyOn(s.rig.host, 'setSessionTabVisibility').mockRejectedValueOnce(new Error('disk full'))

    expect(await closeFinishedBotChat(s.runtime, s.bot.id, TASK_CHAT, 'user')).toBe(false)
    expect(placeOf(TASK_CHAT)).toBe('background')
  })

  it('keeps protected or work-holding bot chats in background instead of stopping them', async () => {
    const s = await setup()

    // Home Chat
    expect(await s.closeViaTab(HOME)).toBe(true)
    expect(placeOf(HOME)).toBe('background')

    // Open bot item
    const openItemId = addOpenItem(s.store, s.bot.id, TASK_CHAT)
    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
    s.store.close(openItemId, 'done', 'Done', { kind: 'bot', botId: s.bot.id, chatId: TASK_CHAT })

    // Unread direct mail
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, true)
    s.db.insertMessage({
      id: 'msg-unread-1',
      from: formatOrcaSessionAddress(HOME),
      to: formatOrcaSessionAddress(TASK_CHAT),
      type: 'status',
      priority: 'normal',
      subject: 'Pending note',
      body: 'Unread'
    })
    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
    s.db.db.prepare('UPDATE messages SET read = 1 WHERE id = ?').run('msg-unread-1')

    // Enabled chat-bound automation
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, true)
    s.automations.push(makeAuto('auto-bound', s.bot.id, TASK_CHAT, true))
    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
    s.automations.length = 0

    // External thread-linked chat
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, true)
    s.setLinked([TASK_CHAT])
    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
    s.setLinked([])

    // Teammate still holds a tab
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, true)
    s.tabPeople.set(TASK_CHAT, ['owner', 'teammate:bot-2100:acct-teammate'])
    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
    s.tabPeople.delete(TASK_CHAT)

    // Active orchestration Run with a pending worker
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, true)
    const run = s.db.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    const task = s.db.createTask({ runId: run.id, spec: 'do work' })
    s.db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_w1',
      creator: { kind: 'system' },
      maxDepth: 5
    })
    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(true)
    expect(placeOf(TASK_CHAT)).toBe('background')
    s.db.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?")
      .run(run.id)
    s.db.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(run.id)

    // Once all holds clear, closing via tab stops the provider and ends the chat.
    await s.rig.host.setSessionTabVisibility(TASK_CHAT, true)
    expect(await s.closeViaTab(TASK_CHAT)).toBe(true)
    expect(s.rig.host.hasSession(TASK_CHAT)).toBe(false)
    expect(placeOf(TASK_CHAT)).toBe('closed')
  })
})
