import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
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
import { botChatSessions } from './bot-chat-session'
import { closeReplacedBotChat, handOverReplacedBotChatRuns } from './bot-chat-replacement'
import { saveBotChatSession, type BotStore } from './bot-controller-store'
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

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub providing only the runtime collaborators exercised by these invariants.
const asRuntime = (stub: unknown) => stub as OrcaRuntimeService
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub providing only BotStore methods exercised by saveBotChatSession.
const asBotStore = (stub: unknown) => stub as BotStore
const botRecord = (sessionId: string, conversationName?: string) =>
  agentSessionConversationView(
    agentSessionRecordFixture({
      sessionId,
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) },
      ...(conversationName ? { conversationName } : {})
    })
  )

function asyncItemsRemote(store: BotItemsStore): BotItemsRemote {
  const remote = {
    list: async (query: Parameters<BotItemsStore['list']>[0]) => store.list(query),
    openInChats: async (
      botId: Parameters<BotItemsStore['openInChats']>[0],
      chatIds: Parameters<BotItemsStore['openInChats']>[1],
      limit: Parameters<BotItemsStore['openInChats']>[2]
    ) => store.openInChats(botId, chatIds, limit)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub exposing only BotItemsRemote read methods used here.
  return remote as unknown as BotItemsRemote
}

function messagesFor(db: OrchestrationDb, sessionId: string) {
  type MsgRow = Record<'id' | 'from_handle' | 'to_handle' | 'type' | 'subject' | 'body', string> & {
    payload: string | null
    read: number
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches SQLite messages table columns queried here.
  return db.db
    .prepare('SELECT * FROM messages WHERE to_handle = ? ORDER BY sequence ASC')
    .all(`orca_session_id:${sessionId}`) as MsgRow[]
}

const botLoc = (
  workspaceId: string = folderWorkspaceKey(HOME_FOLDER_ID)
): AgentSessionExecutionLocation => ({
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId,
  workspaceKind: 'folder'
})
function makeAuto(id: string, botId: string, sessionId: string, name = id): Automation {
  const auto = {
    id,
    name,
    prompt: 'p',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    bot: { botId, runsIn: 'chat', resultsTo: 'chat', chat: { sessionId } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow automation fixture for handover tests.
  return auto as unknown as Automation
}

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

const addDispatch = (db: OrchestrationDb, taskId: string, assigneeHandle: string) =>
  db.createDispatchContext({
    taskId,
    assigneeHandle,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })

describe('bot side-chat close, delete, and replace handover to Home Chat', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let itemsStore: BotItemsStore | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    rig = undefined
    db?.close()
    db = undefined
    itemsStore?.dispose()
    itemsStore = undefined
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
  })

  it('keeps custody intact on refused delete, then hands over Runs, mail, items, and automations once delete commits', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-side-chat-delete-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite'))
    const botLocation = botLoc()
    rig = await createQueuedMessageTestRig({ sessionId: SIDE, location: botLocation })
    const { host } = rig
    setStructuredAgentSessionHost(host)
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SIDE)?.child?.phase).toBe('ready')
    )
    await rig.store.setUserConversationName(SIDE, 'Fix PR checks', 'rename')
    expect(await attachRig(host, HOME, 'thread-home', botLocation)).toMatchObject({ ok: true })
    await host.setSessionTabVisibility(HOME, true)

    const bot = makeBot(HOME)
    const run = createCoordRun(db, 'side work', SIDE)
    const task = db.createTask({ runId: run.id, spec: 'fix ci', taskTitle: 'Fix CI job' })
    const dispatch = addDispatch(db, task.id, 'term_worker')
    const report = db.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: dispatchReportMailbox(db, dispatch),
      subject: 'CI fixed',
      type: 'worker_done'
    })
    db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(report.id)

    const added = itemsStore.add(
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
    const item = itemsStore.get(added.uid)!
    const automation = makeAuto('auto-watch-1', bot.id, SIDE, 'Watch PR #42')
    const updatedAutos: { id: string; updates: Partial<Automation> }[] = []
    const notified: [string, string][] = []

    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot], setChatSession: vi.fn() },
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      botItems: { existingStore: async () => asyncItemsRemote(itemsStore!) },
      listAutomations: () => [automation],
      updateAutomation: vi.fn(async (id: string, updates: Partial<Automation>) => {
        updatedAutos.push({ id, updates })
        return { ...automation, ...updates }
      }),
      notifyMessageArrived: (to: string, type: string) => notified.push([to, type])
    })

    // Refused delete commit must leave Runs, automations, and Home Chat untouched.
    vi.spyOn(rig.store, 'forgetChat').mockRejectedValueOnce(new Error('journal write failed'))
    expect(await deleteOrcaChat(runtime, SIDE)).toEqual({
      outcome: 'refused',
      reason: 'unavailable'
    })
    expect([
      Boolean(rig.store.getRecord(SIDE)),
      currentRunCoordinatorOrcaSessionId(db.getRun(run.id)!),
      updatedAutos.length,
      messagesFor(db, HOME).length,
      notified.length
    ]).toEqual([true, SIDE, 0, 0, 0])

    // Retrying delete commits and hands everything over to Home Chat once.
    expect(await deleteOrcaChat(runtime, SIDE)).toEqual({ outcome: 'deleted' })
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(run.id)!)).toBe(HOME)
    expect(db.getMessageById(report.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(updatedAutos).toEqual([
      {
        id: 'auto-watch-1',
        updates: { bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' } }
      }
    ])
    const [notice, ...extra] = messagesFor(db, HOME)
    expect(extra).toEqual([])
    expect([notice?.from_handle, notice?.type]).toEqual([BOT_SIDE_CHAT_NOTICE_SENDER, 'status'])
    expect(notice?.subject).toContain('Fix PR checks')
    expect(notice?.body).toContain(`#${item.number}`)
    expect(notice?.body).toContain(`dispatch:${dispatch.id}`)
    expect(notice?.body).toContain('Watch PR #42')
    expect(notified).toEqual([[formatOrcaSessionAddress(HOME), 'status']])
  })

  it('stays silent when deleting a finished side chat, unbinds non-bot chats, and still retargets automations if notice posting throws', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-side-chat-quiet-'))
    db = new OrchestrationDb(join(tmpDir, 'orchestration.db'))
    itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite'))
    const botLocation = botLoc()
    rig = await createQueuedMessageTestRig({ sessionId: IDLE_SIDE, location: botLocation })
    setStructuredAgentSessionHost(rig.host)
    await eventually(() =>
      expect(rig!.host.collaboratorsForTests().sessions.get(IDLE_SIDE)?.child?.phase).toBe('ready')
    )
    expect(await attachRig(rig.host, HOME, 'thread-home-quiet', botLocation)).toMatchObject({
      ok: true
    })
    await rig.host.setSessionTabVisibility(HOME, true)

    const bot = makeBot(HOME)
    const finishedRun = createCoordRun(db, 'already done', IDLE_SIDE)
    const finishedTask = db.createTask({ runId: finishedRun.id, spec: 'done work' })
    const finishedDispatch = addDispatch(db, finishedTask.id, 'term_done')
    db.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
      .run(finishedDispatch.id)
    db.db.prepare("UPDATE tasks SET status = 'completed' WHERE id = ?").run(finishedTask.id)

    const notified: [string, string][] = []
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot], setChatSession: vi.fn() },
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      botItems: { existingStore: async () => asyncItemsRemote(itemsStore!) },
      notifyMessageArrived: (to: string, type: string) => notified.push([to, type])
    })

    expect(await deleteOrcaChat(runtime, IDLE_SIDE)).toEqual({ outcome: 'deleted' })
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(finishedRun.id)!)).toBeNull()
    expect(messagesFor(db, HOME)).toEqual([])
    expect(notified).toEqual([])

    // Non-bot user chat still retires its Runs via retireChatRuns.
    expect(
      await attachRig(rig.host, OTHER_CHAT, 'thread-user-chat', botLoc('regular-folder'))
    ).toMatchObject({ ok: true })
    const userRun = createCoordRun(db, 'user work', OTHER_CHAT)
    expect(await deleteOrcaChat(runtime, OTHER_CHAT)).toEqual({ outcome: 'deleted' })
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(userRun.id)!)).toBeNull()

    // Notice posting error must not drop automation retargeting or hide successful Run handover.
    const activeRun = createCoordRun(db, 'notice error run', SIDE)
    const activeTask = db.createTask({ runId: activeRun.id, spec: 'still running' })
    addDispatch(db, activeTask.id, 'term_active')
    const auto = makeAuto('auto-keep', bot.id, SIDE, 'Keep Wait')
    const retargeted: string[] = []
    vi.spyOn(db, 'insertMessage').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    const res = await handOverBotChatToHome(
      asRuntime({
        ...runtime,
        listAutomations: () => [auto],
        updateAutomation: vi.fn(async (id: string) => {
          retargeted.push(id)
          return auto
        })
      }),
      bot,
      { sessionIds: [SIDE], chatId: SIDE, reason: 'deleted', targetSessionId: HOME }
    )
    expect(res).toEqual({ handedOver: true, targetSessionId: HOME, notified: false })
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(activeRun.id)!)).toBe(HOME)
    expect(retargeted).toEqual(['auto-keep'])

    // Transient Home-open failure during side-chat delete still transfers SQLite custody to saved Home.
    const fallbackSide = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1204')
    expect(await attachRig(rig.host, fallbackSide, 'thread-fallback', botLocation)).toMatchObject({
      ok: true
    })
    const fbRun = createCoordRun(db, 'fallback custody run', fallbackSide)
    const fbTask = db.createTask({ runId: fbRun.id, spec: 'still running' })
    addDispatch(db, fbTask.id, 'term_fb')
    const failingHomeRt = asRuntime({
      ...runtime,
      ensureStructuredAgentSessionHost: vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('home host unavailable'))
    })
    expect(await deleteOrcaChat(failingHomeRt, fallbackSide)).toEqual({ outcome: 'deleted' })
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(fbRun.id)!)).toBe(HOME)

    // Suppressed bot-chat delete still retires any still-bound Runs via retireChatRuns fallback.
    const suppressedSide = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1205')
    expect(
      await attachRig(rig.host, suppressedSide, 'thread-suppressed', botLocation)
    ).toMatchObject({ ok: true })
    const supDelRun = createCoordRun(db, 'suppressed delete run', suppressedSide)
    const supDelTask = db.createTask({ runId: supDelRun.id, spec: 'pending' })
    addDispatch(db, supDelTask.id, 'term_sup_del')
    expect(await withoutBotHandover(bot.id, () => deleteOrcaChat(runtime, suppressedSide))).toEqual(
      { outcome: 'deleted' }
    )
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(supDelRun.id)!)).toBeNull()
    expect(messagesFor(db, HOME).some((m) => m.payload?.includes(fallbackSide))).toBe(true)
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
    const fakeHost = {
      deps: {
        store: {
          getRecord: (id: string) => records.get(id) ?? null,
          getConversation: (id: string) => records.get(id) ?? null,
          listRecords: () => [...records.values()],
          listConversations: () => [...records.values()],
          isSessionTabVisible: (id: string) => records.has(id) && !retired.has(id),
          readOnly: false
        },
        logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }
      },
      reads: {
        agentStarting: () => false,
        startWindingDown: () => false,
        startAttemptsEnded: async () => {}
      },
      hasSession: () => false,
      isSessionTabVisible: (id: string) => records.has(id) && !retired.has(id),
      getSessionTabId: (id: string) => (records.has(id) && !retired.has(id) ? `tab-${id}` : null),
      setSessionTabVisibility: vi.fn(async (id: string, visible: boolean) => {
        void (visible ? retired.delete(id) : retired.add(id))
      }),
      setUserConversationName: vi.fn(async () => {}),
      close: vi.fn(async () => {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test host for close/replace invariants.
    const host = fakeHost as unknown as StructuredAgentSessionHost
    setStructuredAgentSessionHost(host)

    const sideRun = createCoordRun(db, 'side close work', SIDE)
    const sideTask = db.createTask({ runId: sideRun.id, spec: 'run checks' })
    addDispatch(db, sideTask.id, 'term_side')

    let currentBot = bot
    const savedBots: Bot[] = []
    let flushCalls = 0
    const botStore = asBotStore({
      getBots: () => [currentBot],
      saveBot: (next: Bot) => {
        currentBot = next
        savedBots.push(next)
      },
      flushPendingOrThrowAsync: async () => {
        flushCalls++
      }
    })

    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: {
        list: () => [currentBot],
        setChatSession: (id: string, sessionId: string) =>
          saveBotChatSession(botStore, id, sessionId)
      },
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

    // Home /new replacement flushes new Home durably and transfers active Runs without deadlocking.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host satisfies BotChatHost methods used here.
    const chatHost = host as unknown as Parameters<
      typeof botChatSessions
    >[0]['host'] extends () => Promise<infer H>
      ? H
      : never
    const sessions = botChatSessions({
      bots: runtime.bots,
      host: async () => chatHost,
      createChat: async (_b, nextId) => {
        records.set(nextId, botRecord(nextId))
      },
      showTab: async (_b, id) => {
        retired.delete(id)
      },
      closeChat: (id) => closeReplacedBotChat(runtime, id),
      handOverRuns: (b, prev, next) => handOverReplacedBotChatRuns(runtime, b, prev, next),
      dropUnreadMail: async () => {}
    })
    const nextHome = await sessions.reset(bot.id)
    expect(flushCalls).toBe(1)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(sideRun.id)!)).toBe(nextHome)
    expect(messagesFor(db, nextHome)).toHaveLength(1)

    // Flush failure during Home replacement rolls back memory and re-flushes old Home.
    const failingStore = asBotStore({
      ...botStore,
      flushPendingOrThrowAsync: vi
        .fn()
        .mockRejectedValueOnce(new Error('disk full'))
        .mockResolvedValueOnce(undefined)
    })
    await expect(saveBotChatSession(failingStore, bot.id, OTHER_CHAT)).rejects.toThrow('disk full')
    expect(currentBot.chatSessionId).toBe(nextHome)
    expect(failingStore.flushPendingOrThrowAsync).toHaveBeenCalledTimes(2)

    // Bot-deletion suppression blocks handover completely.
    const suppressedRun = createCoordRun(db, 'deleting bot', IDLE_SIDE)
    const supTask = db.createTask({ runId: suppressedRun.id, spec: 'pending' })
    addDispatch(db, supTask.id, 'term_sup')
    const suppressedResult = await withoutBotHandover(bot.id, () =>
      handOverBotChatToHome(runtime, currentBot, {
        sessionIds: [IDLE_SIDE],
        chatId: IDLE_SIDE,
        reason: 'closed',
        targetSessionId: nextHome
      })
    )
    expect(suppressedResult.handedOver).toBe(false)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(suppressedRun.id)!)).toBe(IDLE_SIDE)
    // Replacement handover fallback retires Runs if handover returned early.
    await withoutBotHandover(bot.id, () =>
      handOverReplacedBotChatRuns(runtime, currentBot, IDLE_SIDE, nextHome)
    )
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(suppressedRun.id)!)).toBeNull()

    // External callers cannot spoof BOT_SIDE_CHAT_NOTICE_SENDER.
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
  })

  it('bounds eligibility, SQLite lookups, batch retargeting, crew wakes, and cold DB opens', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'bot-side-handover-perf-'))
    db = new OrchestrationDb(':memory:')
    itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite'))
    const bot = makeBot(HOME)

    // 1. Ineligible closes skip lookAround background classification.
    const lookCalls = vi.fn(() => null)
    const records = new Map<string, ReturnType<typeof botRecord>>([
      [HOME, botRecord(HOME)],
      [SIDE, botRecord(SIDE)]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host double for eligibility gate checks.
    const stubHost = {
      deps: { store: { getConversation: (id: string) => records.get(id) ?? null } },
      hasSession: () => false,
      reads: { agentStarting: () => false, startWindingDown: () => false }
    } as unknown as StructuredAgentSessionHost
    const gateRt = asRuntime({
      bots: { list: () => [bot] },
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: lookCalls, botOfTidyUp: lookCalls }
    })
    expect(prepareClosingBotSideChatHandover(stubHost, SIDE, gateRt, true)).toBeNull()
    expect(prepareClosingBotSideChatHandover(stubHost, OTHER_CHAT, gateRt)).toBeNull()
    expect(prepareClosingBotSideChatHandover(stubHost, HOME, gateRt)).toBeNull()
    await withoutBotHandover(bot.id, async () => {
      expect(prepareClosingBotSideChatHandover(stubHost, SIDE, gateRt)).toBeNull()
    })
    expect(lookCalls).not.toHaveBeenCalled()

    // 2. openInChats scopes to target chat open items only.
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

    // 3-5. open_bot_requests, idx_thread notice dedupe, and single-call updateAutomations batch.
    const reqRun = createCoordRun(db, 'bot request wait', SIDE)
    expect(
      db.admitBotRequest({
        rootKey: 'root-req-1',
        fromBotId: bot.id,
        toBotId: 'bot-peer',
        purpose: 'question',
        depth: 0,
        record: '{}',
        message: {
          id: 'msg_open_req_1',
          from: `run:${reqRun.id}`,
          to: formatOrcaSessionAddress(OTHER_CHAT),
          subject: 'Need review',
          body: 'Please check',
          type: 'question',
          priority: 'normal'
        }
      }).kind
    ).toBe('sent')
    const updateAutomations = vi.fn(async (entries: readonly { id: string }[]) =>
      entries.map(({ id }) => ({ id, automation: { id } }))
    )
    const batchAutos = ['a-1', 'a-2'].map((id) => makeAuto(id, bot.id, SIDE))
    const batchRt = asRuntime({
      bots: { list: () => [bot] },
      getExistingOrchestrationDb: () => db!,
      getOrchestrationDb: () => db!,
      botItems: { existingStore: async () => asyncItemsRemote(itemsStore!) },
      listAutomations: () => batchAutos,
      updateAutomations,
      notifyMessageArrived: vi.fn()
    })
    const opts = {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'closed' as const,
      targetSessionId: HOME
    }
    expect(await handOverBotChatToHome(batchRt, bot, opts)).toEqual({
      handedOver: true,
      targetSessionId: HOME,
      notified: true
    })
    expect(updateAutomations).toHaveBeenCalledTimes(1)
    expect(updateAutomations.mock.calls[0]?.[0]).toHaveLength(2)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(reqRun.id)!)).toBe(HOME)
    expect((await handOverBotChatToHome(batchRt, bot, opts)).notified).toBe(false)
    db.recordBotRequestOutcome('msg_open_req_1', 'answered')
    expect(
      db.db.prepare('SELECT 1 FROM open_bot_requests WHERE from_handle = ?').get(`run:${reqRun.id}`)
    ).toBeUndefined()

    // 6. unbindFinishedRuns uses parties-scoped topology so unrelated crews admit 0 wakes.
    const finishedRun = createCoordRun(db, 'done', IDLE_SIDE)
    const wakes: Parameters<Parameters<OrchestrationDb['crewChanges']['subscribe']>[0]>[0][] = []
    const unsub = db.crewChanges.subscribe((f) => wakes.push(f))
    await handOverBotChatToHome(batchRt, bot, {
      ...opts,
      sessionIds: [IDLE_SIDE],
      chatId: IDLE_SIDE
    })
    unsub()
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(finishedRun.id)!)).toBeNull()
    expect(wakes).toHaveLength(1)
    const skips = {
      deferIdentity: null,
      identityMoved: () => false,
      status: () => {},
      patch: () => {},
      stale: () => {}
    }
    const unrelated = new CrewRelevance()
    unrelated.addSelf({ orcaSessionId: OTHER_CHAT }, ['run:unrelated-run'], undefined)
    expect(admitCrewWake(wakes[0]!, unrelated, skips)).toBe(false)
    const related = new CrewRelevance()
    related.addSelf({ orcaSessionId: IDLE_SIDE }, [`run:${finishedRun.id}`], undefined)
    expect(admitCrewWake(wakes[0]!, related, skips)).toBe(true)

    // 7. Empty handover skips opening an unopened orchestration DB.
    const openSpy = vi.fn(() => db!)
    const coldRt = asRuntime({
      bots: { list: () => [bot] },
      getExistingOrchestrationDb: () => null,
      getOrchestrationDb: openSpy,
      botItems: { existingStore: async () => null },
      listAutomations: () => []
    })
    expect(
      await handOverBotChatToHome(coldRt, bot, {
        ...opts,
        sessionIds: [IDLE_SIDE],
        chatId: IDLE_SIDE
      })
    ).toEqual({ handedOver: false, targetSessionId: null, notified: false })
    expect(openSpy).not.toHaveBeenCalled()
  })
})
