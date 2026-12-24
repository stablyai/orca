import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { botItemEventChatMove } from '../../shared/bots/bot-item-schema'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { structuredWorkerProcessIncarnation } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { RpcContext } from '../runtime/rpc/core'
import type { BotItemWriteResult } from '../runtime/rpc/methods/bots-items-write-support'
import { botItemMailId, sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import { BOT_ITEMS_WRITE_METHODS } from '../runtime/rpc/methods/bots-items-write-methods'
import { sendOwedBotItemMailOnce } from './bot-item-owed-mail'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsHost } from './bot-items-runtime'
import { BotItemsStore } from './bot-items-store'
import { LOOK_AROUND_PROMPT_OPENING } from './bot-look-around-prompt'
import { TIDY_UP_PROMPT_OPENING } from './bot-memory-tidy-up'

const BOT_A_HOME = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3300')
const BOT_A_OLD = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3301')
const BOT_A_NEW = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3302')
const BOT_A_WORKER = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3303')
const BOT_A_CLEARED_ROOT = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3305')
const BOT_A_CLEARED_TIP = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3306')
const BOT_A_LOOK = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3307')
const BOT_A_TIDY = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3308')
const BOT_A_LEGACY_LOOK = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c3309')
const BOT_A_LEGACY_TIDY = testOrcaSessionId('aa1c4c55-1f7e-4c55-9d43-1b1a8c3c330a')
const BOT_B_HOME = testOrcaSessionId('bb1c4c55-1f7e-4c55-9d43-1b1a8c3c3304')

const BOT_A: Bot = {
  id: 'bot-a',
  name: 'Alpha',
  hostId: 'local',
  folder: 'alpha',
  folderWorkspaceId: 'fw-alpha',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: BOT_A_HOME,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const BOT_B: Bot = {
  ...BOT_A,
  id: 'bot-b',
  name: 'Beta',
  folder: 'beta',
  folderWorkspaceId: 'fw-beta',
  chatSessionId: BOT_B_HOME
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs exercising the real bots.items.set handler and SQLite store.
const asStub = <T>(stub: unknown) => stub as T

describe('bots.items.set --chat', () => {
  const dirs: string[] = []
  const dbs: OrchestrationDb[] = []
  const stores: BotItemsStore[] = []
  const setMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.set')!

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

  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'orca-item-set-chat-'))
    dirs.push(dir)
    const db = new OrchestrationDb(join(dir, 'orch.sqlite'))
    dbs.push(db)
    const store = BotItemsStore.open(':memory:')
    stores.push(store)

    const records = new Map(
      [
        agentSessionRecordFixture({
          sessionId: BOT_A_HOME,
          conversationName: 'Home Chat',
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_NEW,
          conversationName: 'Handoff Chat',
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_WORKER,
          conversationName: 'Worker Session',
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_CLEARED_ROOT,
          conversationName: 'Cleared Chat',
          conversationCommand: {
            command: 'clear',
            operationId: 'op-clear-chat-1',
            callerKey: 'caller-1',
            phase: 'committed',
            state: 'completed',
            replacementSessionId: BOT_A_CLEARED_TIP
          },
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_CLEARED_TIP,
          conversationName: 'Cleared Chat',
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_LOOK,
          conversationName: 'Look around',
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_TIDY,
          conversationName: 'Tidy-up',
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_LEGACY_LOOK,
          conversationName: 'Look around',
          lastTurn: {
            state: 'settled',
            prompt: `${LOOK_AROUND_PROMPT_OPENING} check PRs`,
            reply: 'Quiet.',
            at: 1
          },
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_A_LEGACY_TIDY,
          conversationName: 'Tidy-up',
          lastTurn: {
            state: 'settled',
            prompt: `${TIDY_UP_PROMPT_OPENING} nightly`,
            reply: 'Done.',
            at: 1
          },
          location: { workspaceId: folderWorkspaceKey(BOT_A.folderWorkspaceId) }
        }),
        agentSessionRecordFixture({
          sessionId: BOT_B_HOME,
          conversationName: 'Beta Home',
          location: { workspaceId: folderWorkspaceKey(BOT_B.folderWorkspaceId) }
        })
      ].map((r) => [r.sessionId, r])
    )
    // Mark BOT_A_WORKER as a supervised worker dispatch so isBotOwnChat refuses it.
    const run = db.createRun({
      objective: 'Worker run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_A_HOME
    })
    const task = db.createTask({ runId: run.id, spec: 'Subtask' })
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker_alpha',
      processIncarnation: structuredWorkerProcessIncarnation(BOT_A_WORKER),
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })

    setStructuredAgentSessionHost(
      asStub<StructuredAgentSessionHost>({
        deps: {
          store: {
            getRecord: (id: string) => records.get(id) ?? null,
            listRecords: () => [...records.values()],
            getConversation: (id: string) => {
              const rec = records.get(id)
              return rec ? agentSessionConversationView(rec) : null
            },
            listConversations: () => [...records.values()].map(agentSessionConversationView),
            getVisibleSessionTabIndex: () => ({
              present: true,
              sessionIds: [BOT_A_HOME, BOT_A_NEW, BOT_A_WORKER, BOT_A_CLEARED_TIP, BOT_B_HOME]
            })
          }
        }
      })
    )

    const rootOf = (id: string) => (id === BOT_A_CLEARED_TIP ? BOT_A_CLEARED_ROOT : id)
    const itemsHost = new BotItemsHost({
      workRuntime: asStub({ getOrchestrationDb: () => db }),
      db: asStub({ items: () => store, dispose: () => {} }),
      bots: () => [BOT_A, BOT_B],
      githubCache: () => ({ pr: {}, issue: {} }),
      automations: () => [],
      chatTitle: (id) => records.get(id)?.conversationName ?? null,
      chatExists: (id) => records.has(id),
      chatRoot: rootOf,
      threadChats: () => [],
      automationRunChat: () => false,
      notify: () => {},
      sendMail: async () => true
    })

    const sendOwedMail = vi.fn(async () => {})
    const changed = vi.fn()
    const woke: string[] = []
    const runtime = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => [BOT_A, BOT_B] },
      getExistingOrchestrationDb: () => db,
      getOrchestrationDb: () => db,
      lookAround: {
        botOfLook: (sessionId: string) => (sessionId === BOT_A_LOOK ? BOT_A.id : null),
        botOfTidyUp: (sessionId: string) => (sessionId === BOT_A_TIDY ? BOT_A.id : null)
      },
      notifyMessageArrived: (to: string) => woke.push(to),
      botItems: {
        store: () => store,
        openedStore: () => store,
        numbers: { saw: () => {} },
        changed,
        sendOwedMail,
        owningChat: (item: Parameters<BotItemsHost['owningChat']>[0]) => itemsHost.owningChat(item),
        chatRootOf: rootOf,
        chatTitleOf: (id: string) => records.get(id)?.conversationName ?? null,
        chatSource: (
          bot: Pick<Bot, 'chatSessionId'>,
          chatId: string,
          root: (id: string) => string,
          title: string | null
        ) => itemsHost.chatSource(bot, chatId, root, title),
        views: async (items: readonly ReturnType<BotItemsStore['get']>[]) =>
          items.map((item) => ({
            uid: item!.uid,
            number: item!.number,
            owner: {
              botId: item!.ownerBotId,
              name: item!.ownerBotId === BOT_A.id ? 'Alpha' : 'Beta'
            },
            title: item!.title,
            description: item!.description,
            doneMeans: item!.doneMeans,
            status: item!.status,
            chat: itemsHost.owningChat(item!),
            madeBy: null,
            question: null,
            closeNote: item!.closeNote,
            wait: null,
            links: [],
            version: item!.version,
            lastEventId: `e${item!.lastEventId}`,
            othersLastEventId: `e${item!.lastEventId}`,
            snoozedUntil: item!.snoozedUntil,
            lastActivityAt: item!.lastActivityAt,
            createdAt: item!.createdAt,
            updatedAt: item!.updatedAt,
            closedAt: item!.closedAt
          }))
      }
    })

    const ctxFor = (sessionId: string): RpcContext =>
      asStub<RpcContext>({
        runtime,
        orchestrationCaller: { kind: 'session', sessionId, address: `orca_session_id:${sessionId}` }
      })

    const added = store.add(
      {
        ownerBotId: BOT_A.id,
        chatId: BOT_A_OLD,
        source: { kind: 'chat', title: 'Deleted Chat' },
        title: 'Continue work on #62287',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT_A.id, chatId: BOT_A_OLD }
    )
    const runSet = async (params: Parameters<typeof setMethod.handler>[0], sessionId: string) =>
      asStub<BotItemWriteResult>(
        await setMethod.handler(setMethod.params.parse(params), ctxFor(sessionId))
      )
    return {
      db,
      store,
      runtime,
      woke,
      itemsHost,
      runSet,
      itemNumber: String(store.get(added.uid)!.number),
      uid: added.uid
    }
  }

  it('moves an open item with --chat here and --chat chat:<id>, clears gone: true, notifies destination chat on cross-chat move without self-waking on here, and enforces expectedVersion', async () => {
    const { db, store, runtime, woke, itemsHost, runSet, itemNumber, uid } = setup()
    // Initially points to deleted BOT_A_OLD -> gone: true.
    expect(itemsHost.owningChat(store.get(uid)!).gone).toBe(true)
    const v1 = store.get(uid)!.version

    const movedHere = await runSet({ item: itemNumber, chat: 'here' }, BOT_A_NEW)
    expect(movedHere.unchanged).toBeUndefined()
    expect(movedHere.item.chat).toEqual({ id: BOT_A_NEW, kind: 'chat', title: 'Handoff Chat' })
    expect(movedHere.item.version).toBe(v1 + 1)
    // Self-claiming via `--chat here` records a reassigned event (never a fake title edit) and queues no self-wake mail.
    const hereEvents = store.events(uid, 0, 10)
    expect(hereEvents.at(-1)?.kind).toBe('reassigned')
    expect(store.owedMail(0).mails).toEqual([])

    // Re-setting to the same chat is a no-op.
    const sameChat = await runSet({ item: itemNumber, chat: `chat:${BOT_A_NEW}` }, BOT_A_NEW)
    expect(sameChat.unchanged).toBe(true)
    expect(sameChat.item.version).toBe(v1 + 1)

    // Stale expectedVersion refuses without moving.
    await expect(
      runSet({ item: itemNumber, chat: `chat:${BOT_A_HOME}`, expectedVersion: v1 }, BOT_A_NEW)
    ).rejects.toThrow(/changed since you looked/)
    expect(store.get(uid)!.chatId).toBe(BOT_A_NEW)

    // Matching expectedVersion moves cleanly from BOT_A_NEW to BOT_A_HOME and wakes BOT_A_HOME with item mail.
    const movedHome = await runSet(
      { item: itemNumber, chat: `chat:${BOT_A_HOME}`, expectedVersion: v1 + 1 },
      BOT_A_NEW
    )
    expect(movedHome.item.chat).toEqual({ id: BOT_A_HOME, kind: 'home', title: 'Home Chat' })
    const homeEvents = store.events(uid, 0, 10)
    expect(homeEvents.at(-1)?.kind).toBe('reassigned')
    const owedMails = store.owedMail(0).mails
    expect(owedMails).toHaveLength(1)
    expect(owedMails[0]!.chatId).toBe(BOT_A_HOME)
    expect(await sendBotItemMail(runtime, owedMails[0]!)).toBe(true)
    const sent = db.getMessageById(botItemMailId(owedMails[0]!.id))
    expect(sent?.to_handle).toBe(`orca_session_id:${BOT_A_HOME}`)
    expect(sent?.subject).toContain('moved it to this chat')
    expect(sent?.body).toContain('This item is now routed to this chat')
    expect(woke).toEqual([`orca_session_id:${BOT_A_HOME}`])

    // Moving to a /clear-ed chat listed by its canonical root resolves the live tip for eligibility and stores the root.
    const movedCleared = await runSet(
      { item: itemNumber, chat: `chat:${BOT_A_CLEARED_ROOT}` },
      BOT_A_NEW
    )
    expect(movedCleared.item.chat).toEqual({
      id: BOT_A_CLEARED_ROOT,
      kind: 'chat',
      title: 'Cleared Chat'
    })
    expect(store.get(uid)!.chatId).toBe(BOT_A_CLEARED_ROOT)
  })

  it('keeps owner assignment intact on cross-chat pure --chat move and notifies destination without claiming bot assignment', async () => {
    const { db, store, runtime, woke, runSet, itemNumber, uid } = setup()
    // Move to BOT_A_NEW via --chat here, then assign to owner.
    await runSet({ item: itemNumber, chat: 'here' }, BOT_A_NEW)
    store.reassign(uid, { kind: 'owner' }, { kind: 'bot', botId: BOT_A.id, chatId: BOT_A_NEW })
    expect(store.get(uid)!.assigneeKind).toBe('owner')
    const mailBefore = store.owedMail(0).through ?? 0

    // Pure --chat move from BOT_A_NEW to BOT_A_HOME must preserve owner assignment in storage and event data.
    const moved = await runSet({ item: itemNumber, chat: `chat:${BOT_A_HOME}` }, BOT_A_NEW)
    expect(moved.item.chat.id).toBe(BOT_A_HOME)
    expect(store.get(uid)!.assigneeKind).toBe('owner')

    const lastEvent = store.events(uid, 0, 20).at(-1)!
    expect(lastEvent.kind).toBe('reassigned')
    expect(lastEvent.data.from).toEqual({ kind: 'owner' })
    expect(lastEvent.data.to).toEqual({ kind: 'owner' })
    expect(botItemEventChatMove(lastEvent.data)).toEqual({
      from: BOT_A_NEW,
      to: BOT_A_HOME,
      toTitle: 'Home Chat'
    })

    const owedMails = store.owedMail(mailBefore).mails
    expect(owedMails).toHaveLength(1)
    expect(owedMails[0]!.chatId).toBe(BOT_A_HOME)
    expect(await sendBotItemMail(runtime, owedMails[0]!)).toBe(true)
    const sent = db.getMessageById(botItemMailId(owedMails[0]!.id))
    expect(sent?.to_handle).toBe(`orca_session_id:${BOT_A_HOME}`)
    expect(sent?.subject).toContain('moved it to this chat')
    expect(sent?.body).toContain('currently assigned to your owner')
    expect(sent?.body).not.toContain('now assigned to you')
    expect(woke).toEqual([`orca_session_id:${BOT_A_HOME}`])
  })

  it('refuses invalid, cross-bot, worker, unauthorized, and closed chat moves unless reopened', async () => {
    const { store, runSet, itemNumber, uid } = setup()

    await expect(runSet({ item: itemNumber, chat: '' }, BOT_A_NEW)).rejects.toThrow(
      /--chat needs a chat id or `here`/
    )
    await expect(runSet({ item: itemNumber, chat: '   ' }, BOT_A_NEW)).rejects.toThrow(
      /--chat needs a chat id or `here`/
    )

    // Another bot's chat is refused.
    await expect(
      runSet({ item: itemNumber, chat: `chat:${BOT_B_HOME}` }, BOT_A_NEW)
    ).rejects.toThrow(/has no chat/)

    // Ephemeral worker session is refused.
    await expect(
      runSet({ item: itemNumber, chat: `chat:${BOT_A_WORKER}` }, BOT_A_NEW)
    ).rejects.toThrow(/never an ephemeral worker/)

    // Look around and Tidy-up background runs (tracked in lookAround or legacy records) are refused.
    for (const bgSessionId of [BOT_A_LOOK, BOT_A_TIDY, BOT_A_LEGACY_LOOK, BOT_A_LEGACY_TIDY]) {
      await expect(
        runSet({ item: itemNumber, chat: `chat:${bgSessionId}` }, BOT_A_NEW)
      ).rejects.toThrow(/background run/)
      expect(store.get(uid)!.chatId).toBe(BOT_A_OLD)
    }

    // Another bot cannot move Alpha's item.
    await expect(runSet({ item: itemNumber, chat: 'here' }, BOT_B_HOME)).rejects.toThrow(
      /belongs to another bot/
    )

    // Closed item cannot move without reopening, and succeeds when reopened in the same call.
    store.close(uid, 'done', 'Shipped', { kind: 'bot', botId: BOT_A.id, chatId: BOT_A_NEW })
    await expect(runSet({ item: itemNumber, chat: 'here' }, BOT_A_NEW)).rejects.toThrow(/reopen it/)

    const reopened = await runSet({ item: itemNumber, chat: 'here', status: 'working' }, BOT_A_NEW)
    expect(reopened.item.status).toBe('working')
    expect(reopened.item.chat.id).toBe(BOT_A_NEW)
  })

  it('retargets stale in-flight item mail when --chat here moves one item out of a multi-item batch', async () => {
    const { db, store, runtime, runSet } = setup()
    const item1 = store.add(
      {
        ownerBotId: BOT_A.id,
        chatId: BOT_A_HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Stays in Home',
        status: 'planned',
        links: []
      },
      { kind: 'bot', botId: BOT_A.id, chatId: BOT_A_HOME },
      1_000
    )
    const item2 = store.add(
      {
        ownerBotId: BOT_A.id,
        chatId: BOT_A_HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Moves to Handoff Chat',
        status: 'planned',
        links: []
      },
      { kind: 'bot', botId: BOT_A.id, chatId: BOT_A_HOME },
      1_100
    )
    const item2Number = String(store.get(item2.uid)!.number)

    // Single owner batch action produces one owed mail covering both items while both live in BOT_A_HOME.
    store.ownerStatus({ uids: [item1.uid, item2.uid], to: 'working' }, { kind: 'owner' }, 2_000)
    const initialMails = store.owedMail(0).mails
    expect(initialMails).toHaveLength(1)
    expect(initialMails[0]!.changes).toHaveLength(2)
    const [event1, event2] = initialMails[0]!.changes.map(({ event }) => event)

    const writes = new BotItemWriteRevisions()
    const remote = asStub<Parameters<typeof sendOwedBotItemMailOnce>[0]>({
      owedMail: async (after: number) => store.owedMail(after),
      markMailSent: async (ids: readonly number[]) => store.markMailSent(ids)
    })

    // While the first mail snapshot is in flight, BOT_A_NEW claims item2 via --chat here.
    let movedDuringFlight = false
    await sendOwedBotItemMailOnce(
      remote,
      async (mail) => {
        if (!movedDuringFlight) {
          movedDuringFlight = true
          await runSet({ item: item2Number, chat: 'here' }, BOT_A_NEW)
          writes.sent('set', [item2.uid])
        }
        return sendBotItemMail(runtime, mail)
      },
      (err) => {
        throw err
      },
      writes
    )

    // Stale combined mail was skipped; retry regrouped item1 -> BOT_A_HOME and item2 -> BOT_A_NEW with distinct IDs.
    expect(db.getMessageById(botItemMailId(event1!.id))?.to_handle).toBe(
      `orca_session_id:${BOT_A_HOME}`
    )
    expect(db.getMessageById(botItemMailId(event2!.id))?.to_handle).toBe(
      `orca_session_id:${BOT_A_NEW}`
    )
    expect(store.owedMail(0).mails).toEqual([])
  })
})
