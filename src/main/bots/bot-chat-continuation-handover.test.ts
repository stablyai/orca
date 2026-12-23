import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { foundAgentSessionRecord } from '../runtime/agent-session/records/agent-session-record-founding'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../runtime/orchestration/db/runs/run-coordinator-orca-session'
import { updateRuntimeAutomations } from '../runtime/integrations/automations/runtime-automation-batch-update'
import { botItemMailId, sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import { sendOwedBotItemMailOnce } from './bot-item-owed-mail'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsHost } from './bot-items-runtime'
import { BotItemsStore } from './bot-items-store'
import type { BotItemsRemote } from './bot-items-ops'
import { handOverBotChatToHome } from './bot-side-chat-handover'

const HOME = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2200')
const SIDE = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2201')
const SUCC_1 = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2202')
const SUCC_2 = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2203')
const SUCC_CLEARED = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2204')
const OTHER_BOT_HOME = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2205')
const HOME_FOLDER_ID = 'fw-bot-2200'
const OTHER_FOLDER_ID = 'fw-bot-2299'

const makeBot = (id = 'bot-2200', folderWorkspaceId = HOME_FOLDER_ID, home = HOME): Bot => ({
  id,
  name: id === 'bot-2200' ? 'Builder Bot' : 'Other Bot',
  hostId: 'local',
  folder: id,
  folderWorkspaceId,
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: home,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs exercising real handover and store code.
const asStub = <T>(stub: unknown) => stub as T

function mountRecords(records: readonly AgentSessionRecord[], visibleIds?: ReadonlySet<string>) {
  const byId = new Map(records.map((r) => [r.sessionId, r]))
  const views = new Map(records.map((r) => [r.sessionId, agentSessionConversationView(r)]))
  const visible = [...(visibleIds ?? byId.keys())]
  setStructuredAgentSessionHost(
    asStub<StructuredAgentSessionHost>({
      deps: {
        store: {
          getRecord: (id: string) => byId.get(id) ?? null,
          listRecords: () => [...byId.values()],
          getConversation: (id: string) => views.get(id) ?? null,
          listConversations: () => [...views.values()],
          getVisibleSessionTabIndex: () => ({ present: true, sessionIds: visible })
        }
      }
    })
  )
}

function makeItemsRemote(store: BotItemsStore): BotItemsRemote {
  return asStub<BotItemsRemote>({
    openInChats: async (botId: string, chatIds: readonly string[], limit: number) =>
      store.openInChats(botId, chatIds, limit),
    rebindChatItems: async (
      botId: string,
      fromChatIds: readonly string[],
      toChat: Parameters<BotItemsStore['rebindChatItems']>[2]
    ) => store.rebindChatItems(botId, fromChatIds, toChat),
    get: async (uid: string) => store.get(uid),
    owedMail: async (after: number) => store.owedMail(after),
    markMailSent: async (ids: readonly number[]) => store.markMailSent(ids)
  })
}

function makeAuto(id: string, botId: string, sessionId: string): Automation {
  return asStub<Automation>({
    id,
    name: `Wait ${id}`,
    prompt: 'check',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    bot: { botId, runsIn: 'chat', resultsTo: 'chat', chat: { sessionId } }
  })
}

function seedActiveRun(
  db: OrchestrationDb,
  coordinatorSessionId: OrcaSessionId,
  workerHandle = 'orca_session_id:worker-2200'
): string {
  const run = db.createRun({
    objective: 'Active work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: coordinatorSessionId
  })
  const task = db.createTask({ runId: run.id, spec: 'Implement fix' })
  db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: workerHandle,
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  return run.id
}

function messagesTo(db: OrchestrationDb, sessionId: string) {
  return asStub<{ to_handle: string; body: string }[]>(
    db.db
      .prepare('SELECT to_handle, body FROM messages WHERE to_handle = ? ORDER BY sequence ASC')
      .all(`orca_session_id:${sessionId}`)
  )
}

describe('cross-model continuation lineage and delete-time handover', () => {
  const dirs: string[] = []
  const dbs: OrchestrationDb[] = []
  const stores: BotItemsStore[] = []

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    for (const store of stores.splice(0)) {
      store.dispose()
    }
    for (const db of dbs.splice(0)) {
      db.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function openDbAndStore() {
    const dir = mkdtempSync(join(tmpdir(), 'orca-handoff-successor-'))
    dirs.push(dir)
    const db = new OrchestrationDb(join(dir, 'orch.sqlite'))
    dbs.push(db)
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    return { db, store }
  }

  it('persists continuedFrom on founded records and drops malformed continuedFrom on decode', () => {
    const base = agentSessionRecordFixture({ sessionId: SUCC_1 })
    const founded = foundAgentSessionRecord(
      {
        sessionId: base.sessionId,
        location: base.location,
        provider: base.provider,
        accountHome: base.accountHome,
        continuedFrom: { sessionId: SIDE }
      },
      { claimKeyId: 'claim-1', now: 1_000 }
    )
    expect(founded.continuedFrom).toEqual({ sessionId: SIDE })

    const encoded = encodeAgentSessionRecord(founded)
    expect(decodePersistedAgentSessionRecord(encoded)).toEqual({
      record: founded,
      normalized: false
    })

    const bad = { ...encoded, continuedFrom: { sessionId: '' } }
    const decodedBad = decodePersistedAgentSessionRecord(asStub<typeof encoded>(bad))
    expect(decodedBad.normalized).toBe(true)
    expect(decodedBad.record.continuedFrom).toBeUndefined()
  })

  it('hands deleted side chat items, runs, automations, and item mail to a unique live successor without gone: true', async () => {
    const { db, store } = openDbAndStore()
    const bot = makeBot()
    const homeRec = agentSessionRecordFixture({
      sessionId: HOME,
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succRec = agentSessionRecordFixture({
      sessionId: SUCC_1,
      conversationName: 'Continued Chat',
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    // SIDE is already deleted from the record store when handover runs.
    mountRecords([homeRec, succRec])

    const actor = { kind: 'bot' as const, botId: bot.id, chatId: SIDE }
    const openItem = store.add(
      {
        ownerBotId: bot.id,
        chatId: SIDE,
        source: { kind: 'chat', title: 'Old Chat' },
        title: 'Track PR #62287',
        status: 'working',
        links: []
      },
      actor,
      1_000
    )
    const closedItem = store.add(
      {
        ownerBotId: bot.id,
        chatId: SIDE,
        source: { kind: 'chat', title: 'Old Chat' },
        title: 'Already shipped',
        status: 'working',
        links: []
      },
      actor,
      1_100
    )
    store.close(closedItem.uid, 'done', 'Done', actor, undefined, 1_200)

    const runId = seedActiveRun(db, SIDE)
    const updateAutomations = vi.fn(async (entries: readonly { id: string }[]) =>
      entries.map(({ id }) => ({ id, automation: { id } }))
    )
    const changed = vi.fn()
    const woke: string[] = []
    const itemsHost = new BotItemsHost({
      workRuntime: asStub({ getOrchestrationDb: () => db }),
      db: asStub({ items: () => makeItemsRemote(store), dispose: () => {} }),
      bots: () => [bot],
      githubCache: () => ({ pr: {}, issue: {} }),
      automations: () => [],
      chatTitle: (id) => (id === SUCC_1 ? 'Continued Chat' : id === HOME ? 'Home Chat' : null),
      chatExists: (id) => id === HOME || id === SUCC_1,
      chatRoot: (id) => id,
      threadChats: () => [],
      automationRunChat: () => false,
      notify: () => {},
      sendMail: async () => true
    })

    const rt = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      listAutomations: () => [makeAuto('auto-1', bot.id, SIDE)],
      updateAutomations,
      notifyMessageArrived: (to: string) => woke.push(to),
      botItems: {
        existingStore: async () => makeItemsRemote(store),
        openedStore: () => makeItemsRemote(store),
        chatRootOf: (id: string) => id,
        chatTitleOf: (id: string) => (id === SUCC_1 ? 'Continued Chat' : null),
        chatSource: (
          b: Pick<Bot, 'chatSessionId'>,
          chatId: string,
          root: (id: string) => string,
          title: string | null
        ) => itemsHost.chatSource(b, chatId, root, title),
        owningChat: (item: Parameters<BotItemsHost['owningChat']>[0]) => itemsHost.owningChat(item),
        changed
      }
    })

    // Before handover, SIDE is deleted so the item shows gone: true.
    expect(itemsHost.owningChat(store.get(openItem.uid)!)).toEqual({
      id: SIDE,
      kind: 'chat',
      title: 'Old Chat',
      gone: true
    })

    const res = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      chatTitle: 'Old Chat',
      reason: 'deleted'
    })

    expect(res).toEqual({ handedOver: true, targetSessionId: SUCC_1, notified: true })
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(runId)!)).toBe(SUCC_1)
    expect(updateAutomations).toHaveBeenCalledWith([
      {
        id: 'auto-1',
        updates: {
          botChat: { sessionId: SUCC_1, title: 'Continued Chat' },
          expectedBotChatSessionId: SIDE
        }
      }
    ])
    expect(changed).toHaveBeenCalledWith([
      expect.objectContaining({ uid: openItem.uid, ownerBotId: bot.id })
    ])

    // Open item now points to the live successor without gone: true; closed item stayed on SIDE.
    const movedOpen = store.get(openItem.uid)!
    expect(movedOpen.chatId).toBe(SUCC_1)
    expect(itemsHost.owningChat(movedOpen)).toEqual({
      id: SUCC_1,
      kind: 'chat',
      title: 'Continued Chat'
    })
    expect(store.get(closedItem.uid)!.chatId).toBe(SIDE)

    // Handover notice reached SUCC_1, never HOME.
    expect(messagesTo(db, SUCC_1)).toHaveLength(1)
    expect(messagesTo(db, HOME)).toHaveLength(0)

    // Subsequent owner comment mail wakes SUCC_1, not HOME.
    store.ownerComment(openItem.uid, 'Any update?', { kind: 'owner' }, [], 2_000)
    const [commentMail] = store.owedMail(0).mails
    expect(await sendBotItemMail(rt, commentMail!)).toBe(true)
    expect(db.getMessageById(botItemMailId(commentMail!.id))?.to_handle).toBe(
      `orca_session_id:${SUCC_1}`
    )
    expect(woke).toEqual([`orca_session_id:${SUCC_1}`, `orca_session_id:${SUCC_1}`])
  })

  it('resolves a single successor across /clear lineage', async () => {
    const { db, store } = openDbAndStore()
    const bot = makeBot()
    const homeRec = agentSessionRecordFixture({
      sessionId: HOME,
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succRoot = agentSessionRecordFixture({
      sessionId: SUCC_1,
      continuedFrom: { sessionId: SIDE },
      conversationCommand: {
        command: 'clear',
        operationId: 'op-clear-1',
        callerKey: 'caller-1',
        phase: 'committed',
        state: 'completed',
        replacementSessionId: SUCC_CLEARED
      },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succTip = agentSessionRecordFixture({
      sessionId: SUCC_CLEARED,
      conversationName: 'Cleared Successor',
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    mountRecords([homeRec, succRoot, succTip], new Set([HOME, SUCC_CLEARED]))

    const runId = seedActiveRun(db, SIDE)
    const rt = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      listAutomations: () => [],
      notifyMessageArrived: vi.fn(),
      botItems: { existingStore: async () => makeItemsRemote(store) }
    })

    const res = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })

    expect(res.targetSessionId).toBe(SUCC_1)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(runId)!)).toBe(SUCC_1)

    // When the /clear tip tab is retired (excluded from the visible index), handover falls back to Home.
    mountRecords([homeRec, succRoot, succTip], new Set([HOME]))
    const retiredRunId = seedActiveRun(db, SIDE, 'orca_session_id:worker-2202')
    const retiredRes = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })
    expect(retiredRes.targetSessionId).toBe(HOME)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(retiredRunId)!)).toBe(HOME)
  })

  it('falls back to Home Chat when multiple live successors or no eligible live successor exist', async () => {
    const { db, store } = openDbAndStore()
    const bot = makeBot()
    const homeRec = agentSessionRecordFixture({
      sessionId: HOME,
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succA = agentSessionRecordFixture({
      sessionId: SUCC_1,
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succB = agentSessionRecordFixture({
      sessionId: SUCC_2,
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    mountRecords([homeRec, succA, succB])

    const actor = { kind: 'bot' as const, botId: bot.id, chatId: SIDE }
    const item = store.add(
      {
        ownerBotId: bot.id,
        chatId: SIDE,
        source: { kind: 'chat', title: 'Old Chat' },
        title: 'Ambiguous item',
        status: 'working',
        links: []
      },
      actor
    )
    const runId1 = seedActiveRun(db, SIDE)
    const updateAutomations = vi.fn(async (entries: readonly { id: string }[]) =>
      entries.map(({ id }) => ({ id, automation: { id } }))
    )
    const rt = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      listAutomations: () => [makeAuto('auto-ambig', bot.id, SIDE)],
      updateAutomations,
      notifyMessageArrived: vi.fn(),
      botItems: { existingStore: async () => makeItemsRemote(store) }
    })

    const ambigRes = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })
    expect(ambigRes.targetSessionId).toBe(HOME)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(runId1)!)).toBe(HOME)
    expect(store.get(item.uid)!.chatId).toBe(SIDE)
    expect(updateAutomations).toHaveBeenCalledWith([
      { id: 'auto-ambig', updates: { clearBotChat: true, expectedBotChatSessionId: SIDE } }
    ])

    // A continuation belonging to another bot must never inherit this bot's deleted chat.
    const otherBotSucc = agentSessionRecordFixture({
      sessionId: OTHER_BOT_HOME,
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(OTHER_FOLDER_ID) }
    })
    mountRecords([homeRec, otherBotSucc])
    const runId2 = seedActiveRun(db, SIDE, 'orca_session_id:worker-2201')
    const noMatchRes = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })
    expect(noMatchRes.targetSessionId).toBe(HOME)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(runId2)!)).toBe(HOME)
  })

  it('surfaces a failed item rebind as partial transfer and keeps retry working', async () => {
    const { db, store } = openDbAndStore()
    const bot = makeBot()
    const homeRec = agentSessionRecordFixture({
      sessionId: HOME,
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succRec = agentSessionRecordFixture({
      sessionId: SUCC_1,
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    mountRecords([homeRec, succRec])

    const item = store.add(
      {
        ownerBotId: bot.id,
        chatId: SIDE,
        source: { kind: 'chat', title: 'Old Chat' },
        title: 'Retryable item',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: bot.id, chatId: SIDE }
    )
    let failOnce = true
    const remote = makeItemsRemote(store)
    const flakyRemote: BotItemsRemote = {
      ...remote,
      rebindChatItems: async (botId, fromIds, target) => {
        if (failOnce) {
          failOnce = false
          throw new Error('SQLITE_BUSY')
        }
        return remote.rebindChatItems!(botId, fromIds, target)
      }
    }
    const rt = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      listAutomations: () => [],
      updateAutomations: vi.fn(async () => []),
      notifyMessageArrived: vi.fn(),
      botItems: { existingStore: async () => flakyRemote }
    })

    const failed = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })
    expect(failed.targetSessionId).toBe(SUCC_1)
    expect(failed.itemsRebindFailed).toBe(true)
    expect(store.get(item.uid)!.chatId).toBe(SIDE)
    const partialNotice = messagesTo(db, SUCC_1)
    expect(partialNotice).toHaveLength(1)
    expect(partialNotice[0]!.body).toContain('could not move its open items automatically')
    expect(partialNotice[0]!.body).toContain('orca bot item set <id> --chat here')

    // Retrying handover after the transient store failure rebinds the item and posts the full notice.
    const retried = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })
    expect(retried.itemsRebindFailed).toBeUndefined()
    expect(store.get(item.uid)!.chatId).toBe(SUCC_1)
    const notices = messagesTo(db, SUCC_1)
    expect(notices).toHaveLength(2)
    expect(notices[1]!.body).toContain(
      'open items, worker reports, item mail, and linked waits now route here'
    )
  })

  it('attempts item rebind and preserves failure when openInChats throws during handover with an active Run', async () => {
    const { db, store } = openDbAndStore()
    const bot = makeBot()
    const homeRec = agentSessionRecordFixture({
      sessionId: HOME,
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succRec = agentSessionRecordFixture({
      sessionId: SUCC_1,
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    mountRecords([homeRec, succRec])

    const item = store.add(
      {
        ownerBotId: bot.id,
        chatId: SIDE,
        source: { kind: 'chat', title: 'Old Chat' },
        title: 'Item hidden by openInChats error',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: bot.id, chatId: SIDE }
    )
    const runId = seedActiveRun(db, SIDE)
    const remote = makeItemsRemote(store)
    let failRebind = true
    const brokenLookupRemote: BotItemsRemote = {
      ...remote,
      openInChats: async () => {
        throw new Error('SQLITE_CORRUPT_INDEX')
      },
      rebindChatItems: async (botId, fromIds, target) => {
        if (failRebind) {
          throw new Error('SQLITE_BUSY')
        }
        return remote.rebindChatItems!(botId, fromIds, target)
      }
    }
    const rt = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      listAutomations: () => [],
      updateAutomations: vi.fn(async () => []),
      notifyMessageArrived: vi.fn(),
      botItems: { existingStore: async () => brokenLookupRemote }
    })

    // When both openInChats and rebindChatItems fail, the Run moves to SUCC_1,
    // itemsRebindFailed is surfaced, and the notice warns instead of claiming full transfer.
    const partial = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })
    expect(partial.targetSessionId).toBe(SUCC_1)
    expect(partial.itemsRebindFailed).toBe(true)
    expect(currentRunCoordinatorOrcaSessionId(db.getRun(runId)!)).toBe(SUCC_1)
    expect(store.get(item.uid)!.chatId).toBe(SIDE)
    const noticesAfterFail = messagesTo(db, SUCC_1)
    expect(noticesAfterFail).toHaveLength(1)
    expect(noticesAfterFail[0]!.body).toContain('could not move its open items automatically')

    // When openInChats still fails but rebindChatItems succeeds, the item transfers cleanly.
    failRebind = false
    const recovered = await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })
    expect(recovered.targetSessionId).toBe(SUCC_1)
    expect(recovered.itemsRebindFailed).toBeUndefined()
    expect(store.get(item.uid)!.chatId).toBe(SUCC_1)
    const noticesAfterRecover = messagesTo(db, SUCC_1)
    expect(noticesAfterRecover).toHaveLength(2)
    expect(noticesAfterRecover[1]!.body).toContain(
      'open items, worker reports, item mail, and linked waits now route here'
    )
  })

  it('invalidates stale in-flight item mail snapshotted before delete-time rebind and delivers to the successor on retry', async () => {
    const { db, store } = openDbAndStore()
    const bot = makeBot()
    const homeRec = agentSessionRecordFixture({
      sessionId: HOME,
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succRec = agentSessionRecordFixture({
      sessionId: SUCC_1,
      conversationName: 'Continued Chat',
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    mountRecords([homeRec, succRec])

    const actor = { kind: 'bot' as const, botId: bot.id, chatId: SIDE }
    const item = store.add(
      {
        ownerBotId: bot.id,
        chatId: SIDE,
        source: { kind: 'chat', title: 'Old Chat' },
        title: 'In-flight comment item',
        status: 'working',
        links: []
      },
      actor,
      1_000
    )
    const comment = store.ownerComment(item.uid, 'Follow up here', { kind: 'owner' }, [], 2_000)
    const writes = new BotItemWriteRevisions()
    const baseRemote = makeItemsRemote(store)
    const remote: BotItemsRemote = {
      ...baseRemote,
      rebindChatItems: async (botId, fromIds, target) => {
        writes.sent('rebindChatItems', [botId, fromIds, target])
        return baseRemote.rebindChatItems(botId, fromIds, target)
      }
    }
    const itemsHost = new BotItemsHost({
      workRuntime: asStub({ getOrchestrationDb: () => db }),
      db: asStub({ items: () => remote, dispose: () => {} }),
      bots: () => [bot],
      githubCache: () => ({ pr: {}, issue: {} }),
      automations: () => [],
      chatTitle: (id) => (id === SUCC_1 ? 'Continued Chat' : id === HOME ? 'Home Chat' : null),
      chatExists: (id) => id === HOME || id === SUCC_1,
      chatRoot: (id) => id,
      threadChats: () => [],
      automationRunChat: () => false,
      notify: () => {},
      sendMail: async () => true
    })
    const woke: string[] = []
    const rt = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      listAutomations: () => [],
      updateAutomations: vi.fn(async () => []),
      notifyMessageArrived: (to: string) => woke.push(to),
      botItems: {
        existingStore: async () => remote,
        openedStore: () => remote,
        itemWrites: writes,
        chatRootOf: (id: string) => id,
        chatTitleOf: (id: string) => (id === SUCC_1 ? 'Continued Chat' : null),
        chatSource: (
          b: Pick<Bot, 'chatSessionId'>,
          chatId: string,
          root: (id: string) => string,
          title: string | null
        ) => itemsHost.chatSource(b, chatId, root, title),
        owningChat: (entry: Parameters<BotItemsHost['owningChat']>[0]) =>
          itemsHost.owningChat(entry),
        changed: vi.fn()
      }
    })

    // Simulate mail drain snapshotting chatId=SIDE before delete handover rebinds the item to SUCC_1.
    let rebindTriggered = false
    await sendOwedBotItemMailOnce(
      remote,
      async (mail) => {
        if (!rebindTriggered) {
          rebindTriggered = true
          await handOverBotChatToHome(rt, bot, {
            sessionIds: [SIDE],
            chatId: SIDE,
            chatTitle: 'Old Chat',
            reason: 'deleted'
          })
        }
        return sendBotItemMail(rt, mail)
      },
      (err) => {
        throw err
      },
      writes
    )

    // The owner comment must reach SUCC_1 under its exact event mail ID and never fall back to HOME.
    const delivered = db.getMessageById(botItemMailId(comment.eventId!))
    expect(delivered?.to_handle).toBe(`orca_session_id:${SUCC_1}`)
    expect(messagesTo(db, HOME)).toEqual([])
    expect(store.owedMail(0).mails).toEqual([])
  })

  it('preserves an automation destination edited during successor lookup', async () => {
    const { db, store } = openDbAndStore()
    const bot = makeBot()
    const homeRec = agentSessionRecordFixture({
      sessionId: HOME,
      conversationName: 'Home Chat',
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    const succRec = agentSessionRecordFixture({
      sessionId: SUCC_1,
      conversationName: 'Continued Chat',
      continuedFrom: { sessionId: SIDE },
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    mountRecords([homeRec, succRec])

    const disabledEdited: Automation = {
      ...makeAuto('auto-edited', bot.id, SIDE),
      enabled: false
    }
    const disabledStillOld: Automation = {
      ...makeAuto('auto-still-old', bot.id, SIDE),
      enabled: false
    }
    const persisted = new Map<string, Automation>([
      [disabledEdited.id, disabledEdited],
      [disabledStillOld.id, disabledStillOld]
    ])
    const runtimeStore = asStub<Parameters<typeof updateRuntimeAutomations>[0]>({
      getSettings: () => ({ botsEnabled: true }),
      listAutomations: () => [...persisted.values()],
      getBots: () => [bot],
      updateAutomations: (
        entries: readonly { id: string; updates: { bot?: Automation['bot'] } }[]
      ) =>
        entries.map(({ id, updates }) => {
          const prev = persisted.get(id)!
          const next: Automation = { ...prev, ...(updates.bot ? { bot: updates.bot } : {}) }
          persisted.set(id, next)
          return { id, automation: next }
        })
    })

    // Simulate an intervening edit moving `auto-edited` from SIDE -> SUCC_2 while successor lookup awaits.
    let editedDuringLookup = false
    const rt = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {
        if (!editedDuringLookup) {
          editedDuringLookup = true
          persisted.set(disabledEdited.id, {
            ...disabledEdited,
            bot: { ...disabledEdited.bot!, chat: { sessionId: SUCC_2, title: 'Chat C' } }
          })
        }
      },
      bots: { list: () => [bot] },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      listAutomations: () => [...persisted.values()],
      updateAutomations: (entries) => updateRuntimeAutomations(runtimeStore, entries),
      notifyMessageArrived: vi.fn(),
      botItems: { existingStore: async () => makeItemsRemote(store) }
    })

    await handOverBotChatToHome(rt, bot, {
      sessionIds: [SIDE],
      chatId: SIDE,
      reason: 'deleted'
    })

    expect(persisted.get(disabledEdited.id)?.bot?.chat?.sessionId).toBe(SUCC_2)
    expect(persisted.get(disabledStillOld.id)?.bot?.chat?.sessionId).toBe(SUCC_1)

    // Even a stale batch call targeting `auto-edited` with expectedBotChatSessionId=SIDE must preserve SUCC_2.
    await updateRuntimeAutomations(runtimeStore, [
      {
        id: disabledEdited.id,
        updates: {
          botChat: { sessionId: SUCC_1, title: 'Continued Chat' },
          expectedBotChatSessionId: SIDE
        }
      }
    ])
    expect(persisted.get(disabledEdited.id)?.bot?.chat?.sessionId).toBe(SUCC_2)
  })
})
