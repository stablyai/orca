import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { deleteOrcaChat } from '../native-chat/chat-deletion/orca-chat-delete'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { CrewRelevance } from '../runtime/orchestration/crew/crew-changes'
import { admitCrewWake } from '../runtime/orchestration/crew/crew-wake-admission'
import { callerMailProvenance } from '../runtime/orchestration/db/messages/message-orca-provenance'
import { currentRunCoordinatorOrcaSessionId } from '../runtime/orchestration/db/runs/run-coordinator-orca-session'
import { dispatchReportMailbox } from '../runtime/orchestration/workers/reports/dispatch-report-mailbox'
import { botChatSessions, type BotChatHost } from './bot-chat-session'
import { closeReplacedBotChat, handOverReplacedBotChatRuns } from './bot-chat-replacement'
import { BotController } from './bot-controller'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  BOT_SIDE_CHAT_NOTICE_SENDER,
  handOverBotChatToHome,
  prepareClosingBotSideChatHandover,
  withoutBotHandover
} from './bot-side-chat-handover'
import { BotItemsStore } from './bot-items-store'
import type { BotItemsRemote } from './bot-items-ops'

const HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1200')
const SIDE = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1201')
const IDLE_SIDE = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1202')
const OTHER_CHAT = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1203')
const HOME_FOLDER_ID = 'fw-bot-1200'
const makeBot = (chatSessionId: string = HOME, agent: 'codex' | 'claude' = 'codex'): Bot => ({
  id: 'bot-1200',
  name: 'Builder Bot',
  hostId: 'local',
  folder: 'builder-bot',
  folderWorkspaceId: HOME_FOLDER_ID,
  agent,
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
})
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs exercised by these invariants.
const asStub = <T>(stub: unknown) => stub as T
const asRuntime = (stub: unknown) => asStub<OrcaRuntimeService>(stub)
const asRuntimeStore = (stub: unknown) => asStub<RuntimeStore>(stub)
const botRecord = (sessionId: string, conversationName?: string) =>
  agentSessionConversationView(
    agentSessionRecordFixture({
      sessionId,
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) },
      ...(conversationName ? { conversationName } : {})
    })
  )
const asyncItemsRemote = (store: BotItemsStore): BotItemsRemote =>
  asStub<BotItemsRemote>({
    openInChats: async (botId: string, chatIds: readonly string[], limit: number) =>
      store.openInChats(botId, chatIds, limit)
  })
function messagesFor(db: OrchestrationDb, sessionId: string) {
  type MsgRow = Record<'id' | 'from_handle' | 'to_handle' | 'type' | 'subject' | 'body', string> & {
    payload: string | null
    read: number
  }
  return asStub<MsgRow[]>(
    db.db
      .prepare('SELECT * FROM messages WHERE to_handle = ? ORDER BY sequence ASC')
      .all(`orca_session_id:${sessionId}`)
  )
}
const botLoc = (
  workspaceId = folderWorkspaceKey(HOME_FOLDER_ID)
): AgentSessionExecutionLocation => ({
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId,
  workspaceKind: 'folder'
})
const makeAuto = (id: string, botId: string, sessionId: string, name = id): Automation =>
  asStub<Automation>({
    id,
    name,
    prompt: 'p',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    bot: { botId, runsIn: 'chat', resultsTo: 'chat', chat: { sessionId } }
  })
const attachRig = (
  host: StructuredAgentSessionHost,
  sessionId: OrcaSessionId,
  threadId: string,
  location: AgentSessionExecutionLocation
) =>
  host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      providerHandle: { kind: 'codex', threadId },
      location
    })
  )
const createCoordRun = (
  db: OrchestrationDb,
  objective: string,
  coordinatorOrcaSessionId: OrcaSessionId
) =>
  db.createRun({
    objective,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId
  })
const addDispatchedRun = (
  db: OrchestrationDb,
  objective: string,
  sessionId: OrcaSessionId,
  assigneeHandle: string,
  taskTitle?: string
) => {
  const run = createCoordRun(db, objective, sessionId)
  const task = db.createTask({
    runId: run.id,
    spec: objective,
    ...(taskTitle ? { taskTitle } : {})
  })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  return { run, task, dispatch }
}
function makeFakeHost(
  records: Map<string, ReturnType<typeof agentSessionConversationView>>,
  retired = new Set<string>()
): StructuredAgentSessionHost {
  const visible = (id: string) => records.has(id) && !retired.has(id)
  const get = (id: string) => records.get(id) ?? null
  const list = () => [...records.values()]
  const noop = vi.fn(async () => {})
  const fake = {
    deps: {
      store: {
        getRecord: get,
        getConversation: get,
        listRecords: list,
        listConversations: list,
        isSessionTabVisible: visible,
        readOnly: false
      },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }
    },
    reads: { agentStarting: () => false, startWindingDown: () => false, startAttemptsEnded: noop },
    hasSession: () => false,
    isSessionTabVisible: visible,
    getSessionTabId: (id: string) => (visible(id) ? `tab-${id}` : null),
    setSessionTabVisibility: vi.fn(async (id: string, on: boolean) => {
      void (on ? retired.delete(id) : retired.add(id))
    }),
    setUserConversationName: noop,
    close: noop
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test host for close/replace invariants.
  return fake as unknown as StructuredAgentSessionHost
}
describe('bot side-chat close, delete, and replace handover to Home Chat', () => {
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

  async function setupDeleteRig(sessionId: OrcaSessionId, homeThread: string) {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-side-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const botLocation = botLoc()
    const r = (rig = await createQueuedMessageTestRig({ sessionId, location: botLocation }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
    )
    expect(await attachRig(r.host, HOME, homeThread, botLocation)).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    const notified: [string, string][] = []
    const baseRt = {
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot], setHome: vi.fn() },
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'no-one' as const,
      closeChatTabs: async () => ({ hostList: true }),
      getOrchestrationDb: () => d,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      botItems: { existingStore: async () => asyncItemsRemote(store) },
      notifyMessageArrived: (to: string, type: string) => notified.push([to, type])
    }
    return { rig: r, db: d, store, bot, botLocation, notified, baseRt }
  }

  it('keeps custody intact on refused delete, then hands over Runs, mail, items, and automations once delete commits', async () => {
    const {
      rig: r,
      db: d,
      store,
      bot,
      notified,
      baseRt
    } = await setupDeleteRig(SIDE, 'thread-home')
    await r.store.setUserConversationName(SIDE, 'Fix PR checks', 'rename')
    const { run, dispatch } = addDispatchedRun(d, 'side work', SIDE, 'term_worker', 'Fix CI job')
    const report = d.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: dispatchReportMailbox(d, dispatch),
      subject: 'CI fixed',
      type: 'worker_done'
    })
    d.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(report.id)
    const added = store.add(
      {
        ownerBotId: bot.id,
        chatId: SIDE,
        title: 'Keep PR green',
        status: 'working',
        source: { kind: 'chat', title: 'Fix PR checks' },
        links: [{ kind: 'automation', ref: 'auto-watch-1' }]
      },
      { kind: 'bot', botId: bot.id, chatId: SIDE }
    )
    const item = store.get(added.uid)!
    const automation = makeAuto('auto-watch-1', bot.id, SIDE, 'Watch PR #42')
    const updatedAutos: { id: string; updates: Partial<Automation> }[] = []
    const runtime = asRuntime({
      ...baseRt,
      listAutomations: () => [automation],
      updateAutomation: vi.fn(async (id: string, updates: Partial<Automation>) => {
        updatedAutos.push({ id, updates })
        return { ...automation, ...updates }
      })
    })
    // Refused delete commit must leave Runs, automations, and Home Chat untouched.
    vi.spyOn(r.store, 'forgetChat').mockRejectedValueOnce(new Error('journal write failed'))
    expect(await deleteOrcaChat(runtime, SIDE)).toEqual({
      outcome: 'refused',
      reason: 'unavailable'
    })
    expect([
      Boolean(r.store.getRecord(SIDE)),
      currentRunCoordinatorOrcaSessionId(d.getRun(run.id)!),
      updatedAutos.length,
      messagesFor(d, HOME).length,
      notified.length
    ]).toEqual([true, SIDE, 0, 0, 0])
    // Retrying delete commits and hands everything over to Home Chat once.
    expect(await deleteOrcaChat(runtime, SIDE)).toEqual({ outcome: 'deleted' })
    expect(currentRunCoordinatorOrcaSessionId(d.getRun(run.id)!)).toBe(HOME)
    expect(d.getMessageById(report.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(updatedAutos).toEqual([
      {
        id: 'auto-watch-1',
        updates: { bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' } }
      }
    ])
    const [notice, ...extra] = messagesFor(d, HOME)
    expect(extra).toEqual([])
    expect([
      notice?.from_handle,
      notice?.type,
      notice?.subject?.includes('Fix PR checks'),
      notice?.body?.includes(`#${item.number}`),
      notice?.body?.includes(`dispatch:${dispatch.id}`),
      notice?.body?.includes('Watch PR #42')
    ]).toEqual([BOT_SIDE_CHAT_NOTICE_SENDER, 'status', true, true, true, true])
    expect(notified).toEqual([[formatOrcaSessionAddress(HOME), 'status']])
  })

  it('stays silent when deleting a finished side chat, unbinds non-bot chats, and still retargets automations if notice posting throws', async () => {
    const {
      rig: r,
      db: d,
      bot,
      botLocation,
      notified,
      baseRt
    } = await setupDeleteRig(IDLE_SIDE, 'thread-home-quiet')
    const {
      run: finishedRun,
      task: finishedTask,
      dispatch: finishedDispatch
    } = addDispatchedRun(d, 'already done', IDLE_SIDE, 'term_done')
    d.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
      .run(finishedDispatch.id)
    d.db.prepare("UPDATE tasks SET status = 'completed' WHERE id = ?").run(finishedTask.id)
    const runtime = asRuntime(baseRt)

    expect([
      await deleteOrcaChat(runtime, IDLE_SIDE),
      currentRunCoordinatorOrcaSessionId(d.getRun(finishedRun.id)!),
      messagesFor(d, HOME).length,
      notified.length
    ]).toEqual([{ outcome: 'deleted' }, null, 0, 0])
    expect(
      await attachRig(r.host, OTHER_CHAT, 'thread-user-chat', botLoc(folderWorkspaceKey('other')))
    ).toMatchObject({ ok: true })
    const userRun = createCoordRun(d, 'user work', OTHER_CHAT)
    expect([
      await deleteOrcaChat(runtime, OTHER_CHAT),
      currentRunCoordinatorOrcaSessionId(d.getRun(userRun.id)!)
    ]).toEqual([{ outcome: 'deleted' }, null])
    const { run: activeRun } = addDispatchedRun(d, 'notice error run', SIDE, 'term_active')
    const auto = makeAuto('auto-keep', bot.id, SIDE, 'Keep Wait')
    const retargeted: string[] = []
    vi.spyOn(d, 'insertMessage').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    const res = await handOverBotChatToHome(
      asRuntime({
        ...baseRt,
        listAutomations: () => [auto],
        updateAutomation: vi.fn(async (id: string) => (retargeted.push(id), auto))
      }),
      bot,
      { sessionIds: [SIDE], chatId: SIDE, reason: 'deleted', targetSessionId: HOME }
    )
    expect([res, currentRunCoordinatorOrcaSessionId(d.getRun(activeRun.id)!), retargeted]).toEqual([
      { handedOver: true, targetSessionId: HOME, notified: false },
      HOME,
      ['auto-keep']
    ])
    const fallbackSide = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1204')
    expect(await attachRig(r.host, fallbackSide, 'thread-fallback', botLocation)).toMatchObject({
      ok: true
    })
    const { run: fbRun } = addDispatchedRun(d, 'fallback custody run', fallbackSide, 'term_fb')
    const failingHomeRt = asRuntime({
      ...baseRt,
      ensureStructuredAgentSessionHost: vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('home host unavailable'))
    })
    expect([
      await deleteOrcaChat(failingHomeRt, fallbackSide),
      currentRunCoordinatorOrcaSessionId(d.getRun(fbRun.id)!)
    ]).toEqual([{ outcome: 'deleted' }, HOME])
    const suppressedSide = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1205')
    expect(await attachRig(r.host, suppressedSide, 'thread-suppressed', botLocation)).toMatchObject(
      { ok: true }
    )
    const { run: supDelRun } = addDispatchedRun(d, 'suppressed delete', suppressedSide, 'term_sd')
    expect([
      await withoutBotHandover(bot.id, () => deleteOrcaChat(runtime, suppressedSide)),
      currentRunCoordinatorOrcaSessionId(d.getRun(supDelRun.id)!),
      messagesFor(d, HOME).some((m) => m.payload?.includes(fallbackSide))
    ]).toEqual([{ outcome: 'deleted' }, null, true])
  })

  it('hands over Runs on direct side-chat close and Home /new replacement, flushes/rolls back durable Home save, suppresses during bot delete, and blocks sender spoofing', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-side-chat-close-replace-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    const bot = makeBot(HOME, 'claude')
    const records = new Map<string, ReturnType<typeof agentSessionConversationView>>([
      [HOME, botRecord(HOME, 'Home')],
      [SIDE, botRecord(SIDE, 'Review lane')]
    ])
    const retired = new Set<string>()
    const host = makeFakeHost(records, retired)
    setStructuredAgentSessionHost(host)
    const { run: sideRun } = addDispatchedRun(db, 'side close work', SIDE, 'term_side')
    let currentBot = bot
    let flushCalls = 0
    let flushImpl: () => Promise<void> = async () => {
      flushCalls++
    }
    const runtimeStore = asRuntimeStore({
      getBots: () => [currentBot],
      saveBot: (next: Bot) => {
        currentBot = next
      },
      removeBot: vi.fn(),
      getProjectGroups: () => [],
      createProjectGroup: vi.fn(),
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: vi.fn(),
      flushPendingOrThrowAsync: () => flushImpl()
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow deps stub for BotController.setHome.
    const bots = new BotController({
      getStore: () => runtimeStore,
      notifyBotsWritten: vi.fn()
    } as unknown as ConstructorParameters<typeof BotController>[0])
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots,
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'no-one' as const,
      closeChatTabs: async () => ({ hostList: true }),
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      currentLocalStructuredSessionPresentation: () => null,
      captureStructuredAgentSessionPresentation: () => ({ raw: null }),
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      notifyMessageArrived: vi.fn()
    })
    // Direct side-chat close transfers active Run to Home Chat.
    expect(await closeStructuredAgentSessionChild(SIDE, { runtime })).toMatchObject({
      stopped: true
    })
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(sideRun.id)!)).toBe(HOME)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host satisfies BotChatHost methods used here.
    const chatHost = host as unknown as BotChatHost
    const sessions = botChatSessions({
      bots,
      host: async () => chatHost,
      createChat: async (_b, nextId) => {
        records.set(nextId, botRecord(nextId))
      },
      showTab: async (_b, id) => {
        retired.delete(id)
      },
      closeChat: (id) => closeReplacedBotChat(runtime, id),
      handOverRuns: (b, of, prev, next) => handOverReplacedBotChatRuns(runtime, b, prev, next, of),
      dropUnreadMail: async () => {}
    })
    const nextHome = await sessions.reset(bot.id, 'owner')
    expect([
      flushCalls,
      currentRunCoordinatorOrcaSessionId(db.getRun(sideRun.id)!),
      messagesFor(db, nextHome).length
    ]).toEqual([1, nextHome, 1])
    const failFlush = vi
      .fn()
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce(undefined)
    flushImpl = failFlush
    await expect(
      bots.setHome(bot.id, 'owner', { sessionId: OTHER_CHAT, agent: bot.agent })
    ).rejects.toThrow('disk full')
    expect([currentBot.chatSessionId, failFlush.mock.calls.length]).toEqual([nextHome, 2])
    const { run: suppressedRun } = addDispatchedRun(db, 'deleting bot', IDLE_SIDE, 'term_sup')
    const opts = {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'closed' as const,
      targetSessionId: nextHome
    }
    const idleOpts = { ...opts, sessionIds: [IDLE_SIDE], chatId: IDLE_SIDE }
    const suppressedResult = await withoutBotHandover(bot.id, () =>
      handOverBotChatToHome(runtime, currentBot, idleOpts)
    )
    expect([
      suppressedResult.handedOver,
      currentRunCoordinatorOrcaSessionId(db.getRun(suppressedRun.id)!)
    ]).toEqual([false, IDLE_SIDE])
    await withoutBotHandover(bot.id, () =>
      handOverReplacedBotChatRuns(runtime, currentBot, IDLE_SIDE, nextHome)
    )
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(suppressedRun.id)!)).toBeNull()
    expect(() => callerMailProvenance({ from: BOT_SIDE_CHAT_NOTICE_SENDER })).toThrow(
      /Orca's own sender/
    )
    expect(
      callerMailProvenance({
        from: BOT_SIDE_CHAT_NOTICE_SENDER,
        payload: '{}',
        orcaAuthored: 'side-chat-notice'
      })
    ).toBe('{}')
    itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite'))
    const lookCalls = vi.fn(() => null)
    const gateRt = asRuntime({
      bots: { list: () => [bot] },
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: lookCalls, botOfTidyUp: lookCalls }
    })
    expect([
      prepareClosingBotSideChatHandover(host, SIDE, gateRt, true),
      prepareClosingBotSideChatHandover(host, OTHER_CHAT, gateRt),
      prepareClosingBotSideChatHandover(host, HOME, gateRt),
      await withoutBotHandover(bot.id, async () =>
        prepareClosingBotSideChatHandover(host, SIDE, gateRt)
      ),
      lookCalls.mock.calls.length
    ]).toEqual([null, null, null, null, 0])
    for (const [chatId, title] of [
      [SIDE, 'Open side'],
      [OTHER_CHAT, 'Other open']
    ] as const) {
      itemsStore.add(
        {
          ownerBotId: bot.id,
          chatId,
          title,
          status: 'working',
          source: { kind: 'chat', title },
          links: []
        },
        { kind: 'bot', botId: bot.id, chatId }
      )
    }
    expect(itemsStore.openInChats(bot.id, [SIDE], 10).total).toBe(1)
    expect(itemsStore.openInChats(bot.id, [IDLE_SIDE], 10)).toEqual({ items: [], total: 0 })
    const reqRun = createCoordRun(db, 'bot request wait', SIDE)
    expect(
      db.admitBotRequest({
        rootKey: 'rk1',
        fromBotId: bot.id,
        toBotId: 'bot-peer',
        purpose: 'question',
        depth: 0,
        record: '{}',
        message: {
          id: 'msg_open_req_1',
          from: `run:${reqRun.id}`,
          to: formatOrcaSessionAddress(OTHER_CHAT),
          subject: 'Review',
          body: 'Check',
          type: 'question',
          priority: 'normal'
        }
      }).kind
    ).toBe('sent')
    const updateAutomations = vi.fn(async (entries: readonly { id: string }[]) =>
      entries.map(({ id }) => ({ id, automation: { id } }))
    )
    const batchRt = asRuntime({
      bots: { list: () => [bot] },
      getExistingOrchestrationDb: () => db!,
      getOrchestrationDb: () => db!,
      botItems: { existingStore: async () => asyncItemsRemote(itemsStore!) },
      listAutomations: () => ['a-1', 'a-2'].map((id) => makeAuto(id, bot.id, SIDE)),
      updateAutomations,
      notifyMessageArrived: vi.fn()
    })
    const res1 = await handOverBotChatToHome(batchRt, bot, opts)
    const batch = [updateAutomations.mock.calls.length, updateAutomations.mock.calls[0]?.[0].length]
    const res2 = await handOverBotChatToHome(batchRt, bot, opts)
    db.recordBotRequestOutcome('msg_open_req_1', 'answered')
    const openReq = db.db
      .prepare('SELECT 1 FROM open_bot_requests WHERE from_handle = ?')
      .get(`run:${reqRun.id}`)
    expect([
      res1.handedOver,
      res1.targetSessionId,
      res1.notified,
      res2.notified,
      ...batch,
      currentRunCoordinatorOrcaSessionId(db.getRun(reqRun.id)!),
      openReq
    ]).toEqual([true, nextHome, true, false, 1, 2, nextHome, undefined])
    const finishedRun = createCoordRun(db, 'done', IDLE_SIDE)
    const wakes: Parameters<Parameters<OrchestrationDb['crewChanges']['subscribe']>[0]>[0][] = []
    const unsub = db.crewChanges.subscribe((f) => wakes.push(f))
    await handOverBotChatToHome(batchRt, bot, idleOpts)
    unsub()
    const noop = () => {}
    const skips = {
      deferIdentity: null,
      identityMoved: () => false,
      status: noop,
      patch: noop,
      stale: noop
    }
    const [unrelated, related] = [new CrewRelevance(), new CrewRelevance()]
    unrelated.addSelf({ orcaSessionId: OTHER_CHAT }, ['run:unrelated-run'], undefined)
    related.addSelf({ orcaSessionId: IDLE_SIDE }, [`run:${finishedRun.id}`], undefined)
    const openSpy = vi.fn(() => db!)
    const coldRes = await handOverBotChatToHome(
      asRuntime({
        bots: { list: () => [bot] },
        getExistingOrchestrationDb: () => null,
        getOrchestrationDb: openSpy,
        botItems: { existingStore: async () => null },
        listAutomations: () => []
      }),
      bot,
      idleOpts
    )
    expect([
      currentRunCoordinatorOrcaSessionId(db.getRun(finishedRun.id)!),
      wakes.length,
      admitCrewWake(wakes[0]!, unrelated, skips),
      admitCrewWake(wakes[0]!, related, skips),
      coldRes.handedOver,
      openSpy.mock.calls.length
    ]).toEqual([null, 1, false, true, false, 0])
  })

  it('hands an active Run over when an existing chat becomes the owner Home, and refuses a thread chat without closing', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-promote-home-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    const bot = makeBot(HOME, 'claude')
    const records = new Map<string, ReturnType<typeof agentSessionConversationView>>([
      [HOME, botRecord(HOME, 'Home')],
      [SIDE, botRecord(SIDE, 'Review lane')]
    ])
    const retired = new Set<string>()
    const host = makeFakeHost(records, retired)
    setStructuredAgentSessionHost(host)
    const { run } = addDispatchedRun(db, 'promote work', HOME, 'term_promote')
    let currentBot = bot
    const runtimeStore = asRuntimeStore({
      getBots: () => [currentBot],
      saveBot: (next: Bot) => {
        currentBot = next
      },
      removeBot: vi.fn(),
      getProjectGroups: () => [],
      createProjectGroup: vi.fn(),
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: vi.fn(),
      flushPendingOrThrowAsync: async () => {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow deps stub for BotController.setHome.
    const bots = new BotController({
      getStore: () => runtimeStore,
      notifyBotsWritten: vi.fn(),
      botsRoot: () => tmpDir!,
      filesystem: {
        readText: async () => null,
        statFile: async () => false,
        writeText: async () => {}
      }
    } as unknown as ConstructorParameters<typeof BotController>[0])
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots,
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'no-one' as const,
      closeChatTabs: async () => ({ hostList: true }),
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      currentLocalStructuredSessionPresentation: () => null,
      captureStructuredAgentSessionPresentation: () => ({ raw: null }),
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      notifyMessageArrived: vi.fn()
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host satisfies BotChatHost methods used here.
    const chatHost = host as unknown as BotChatHost
    const deps = {
      bots,
      host: async () => chatHost,
      createChat: async (_b: Bot, nextId: string) => {
        records.set(nextId, botRecord(nextId))
      },
      showTab: async () => {},
      closeChat: (id: string) => closeReplacedBotChat(runtime, id),
      handOverRuns: (b: Bot, of: BotHomeOf, prev: string | null, next: string) =>
        handOverReplacedBotChatRuns(runtime, b, prev, next, of),
      dropUnreadMail: async () => {},
      homeOfChat: () => 'owner' as const,
      isThreadLinked: () => false
    }
    const sessions = botChatSessions(deps)
    expect(await sessions.promote(bot.id, SIDE, null, () => ({ sessionId: SIDE }))).toBe(SIDE)
    expect([
      currentBot.chatSessionId,
      currentRunCoordinatorOrcaSessionId(db.getRun(run.id)!)
    ]).toEqual([SIDE, SIDE])
    // A thread-linked chat is refused before anything closes.
    const threadBot = makeBot(SIDE, 'claude')
    currentBot = threadBot
    const refused = botChatSessions({ ...deps, isThreadLinked: () => true })
    await expect(
      refused.promote(threadBot.id, HOME, null, () => ({ sessionId: HOME }))
    ).rejects.toThrow('thread-linked')
    expect(currentBot.chatSessionId).toBe(SIDE)
  })

  it('starts a fresh Home when the target stops while the old Home closes', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-promote-race-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    const bot = makeBot(HOME, 'claude')
    const records = new Map<string, ReturnType<typeof agentSessionConversationView>>([
      [HOME, botRecord(HOME, 'Home')],
      [SIDE, botRecord(SIDE, 'Review lane')]
    ])
    const host = makeFakeHost(records)
    setStructuredAgentSessionHost(host)
    const { run } = addDispatchedRun(db, 'promote race', HOME, 'term_race')
    let currentBot = bot
    const runtimeStore = asRuntimeStore({
      getBots: () => [currentBot],
      saveBot: (next: Bot) => {
        currentBot = next
      },
      removeBot: vi.fn(),
      getProjectGroups: () => [],
      createProjectGroup: vi.fn(),
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: vi.fn(),
      flushPendingOrThrowAsync: async () => {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow deps stub for BotController.setHome.
    const bots = new BotController({
      getStore: () => runtimeStore,
      notifyBotsWritten: vi.fn(),
      botsRoot: () => tmpDir!,
      filesystem: {
        readText: async () => null,
        statFile: async () => false,
        writeText: async () => {}
      }
    } as unknown as ConstructorParameters<typeof BotController>[0])
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots,
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'no-one' as const,
      closeChatTabs: async () => ({ hostList: true }),
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      currentLocalStructuredSessionPresentation: () => null,
      captureStructuredAgentSessionPresentation: () => ({ raw: null }),
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      notifyMessageArrived: vi.fn()
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host satisfies BotChatHost methods used here.
    const chatHost = host as unknown as BotChatHost
    const sessions = botChatSessions({
      bots,
      host: async () => chatHost,
      createChat: async (_b: Bot, nextId: string) => {
        records.set(nextId, botRecord(nextId))
      },
      showTab: async () => {},
      closeChat: (id: string) => closeReplacedBotChat(runtime, id),
      handOverRuns: (b: Bot, of: BotHomeOf, prev: string | null, next: string) =>
        handOverReplacedBotChatRuns(runtime, b, prev, next, of),
      dropUnreadMail: async () => {},
      homeOfChat: () => 'owner' as const,
      isThreadLinked: () => false
    })
    let resolves = 0
    await expect(
      sessions.promote(bot.id, SIDE, null, () => (++resolves === 1 ? { sessionId: SIDE } : null))
    ).rejects.toThrow('a new Home Chat was started')
    const fresh = currentBot.chatSessionId
    expect(fresh).not.toBe(SIDE)
    expect(fresh).not.toBe(HOME)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(run.id)!)).toBe(fresh)
  })
})
