import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { BOT_CHATS_METHODS } from '../runtime/rpc/methods/bots-chats'
import type { RpcContext } from '../runtime/rpc/core'
import { deliver } from './bot-chat-delivery'
import { closeFinishedBotChat, QUIET_BOT_CHAT_CLOSE_MS } from './bot-finished-chat-close'
import {
  closeFinishedBotChatsOnStart,
  closeQuietBotChats,
  createDailyQuietBotChatSweep,
  QUIET_BOT_CHAT_SWEEP_INTERVAL_MS
} from './bot-finished-chat-sweeps'
import { StructuredAgentSessionIdleSweep } from '../native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsStore } from './bot-items-store'
import type { TabPerson } from './team-share/teammate-rules'
import {
  addDoneItem,
  addOpenItem,
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  BG_TASK_CHAT,
  BOT_ACTOR,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  MAIL,
  makeAuto,
  makeBot,
  newerChats,
  NO_TASK_CHAT,
  TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'

// The chat opens on the host clock and the journal stamps sends with Date.now, hours later.
function stampJournalSendsHoursAfterHostClock(): void {
  const realNow = Date.now
  const shift = HOST_TEST_NOW + 3 * 60 * 60 * 1000 - realNow()
  const later = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + shift)
  onTestFinished(() => later.mockRestore())
}

describe('closeFinishedBotChat', () => {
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

  async function setup(sessionId: OrcaSessionId = TASK_CHAT, now?: () => number) {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-finished-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId,
      location: botLoc(),
      now,
      restartable: true
    }))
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
    let onItemsRead: (() => void) | undefined
    let linkedSessions = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    let lookSessions = new Set<string>()
    const emptyRuns = (): { sessionId: string; startedAt: number; endedAt?: number }[] => []
    const bg = {
      tidy: new Set<string>(),
      lookRuns: emptyRuns(),
      tidyRuns: emptyRuns(),
      bots: [bot],
      folders: [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }]
    }
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => bg.bots, assertEnabled: () => {} },
      requireStore: () => ({
        getFolderWorkspaces: () => bg.folders,
        getBots: () => bg.bots,
        getBotsIncludingPending: () => bg.bots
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
        botOfTidyUp: (id: string) => (bg.tidy.has(id) ? bot.id : null),
        get: () => ({
          runs: bg.lookRuns,
          suggestions: [],
          dismissals: [],
          tidyUp: { runs: bg.tidyRuns }
        })
      },
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (linkedSessions.has(id) ? { sessionId: id } : undefined)
      }),
      botItems: {
        itemWrites,
        existingStore: async () => asyncItemsRemote(store, () => onItemsRead?.())
      }
    })
    return {
      tabPeople,
      rig: r,
      db: d,
      store,
      bot,
      runtime,
      automations,
      itemWrites,
      bg,
      setOnItemsRead: (fn: (() => void) | undefined) => {
        onItemsRead = fn
      },
      setLinked: (ids: string[]) => {
        linkedSessions = new Set(ids)
      },
      setLook: (ids: string[]) => {
        lookSessions = new Set(ids)
      }
    }
  }

  const background = (r: QueuedMessageTestRig, id = TASK_CHAT) =>
    r.host.setSessionTabVisibility(id, false, undefined, { background: true })

  type Scenario = Awaited<ReturnType<typeof setup>> & { advance: () => number }

  const finishTurn = async (
    { rig: r, store, bot, advance }: Scenario,
    id = TASK_CHAT,
    threadId = HOST_TEST_THREAD,
    mail?: string
  ) => {
    const sent = mail
      ? r.send(mail, undefined, { sessionId: id, internal: true, from: MAIL })
      : {
          id: await r.workingSend({ fence: r.store.getRecord(id)!.lease.runtimeFence }),
          result: undefined
        }
    if (sent.result) {
      expect(await sent.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(r.dispatch.mock.calls.some(([call]) => call.clientMessageId === sent.id)).toBe(true)
      )
    }
    addDoneItem(store, bot.id, id, 'Ship PR', advance())
    await r.host.settleLateDispatch({
      sessionId: id,
      clientMessageId: sent.id,
      providerIdentity: { provider: 'codex', threadId, turnId: `turn-${sent.id}`, ordinal: 0 }
    })
    await eventually(() => expect(r.host.readStatusSummary(id)?.status).toBe('idle'))
  }

  const expectTabPlace = (
    id: OrcaSessionId,
    place: ReturnType<ReturnType<typeof sessionTabPlaceCheck>>
  ) => expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)).toBe(place)

  const expectKeptAfterTask = async ({ rig: r, runtime, bot }: Scenario, id = TASK_CHAT) => {
    expect(r.host.reads.subscriberCount(id)).toBe(0)
    await closeFinishedBotChat(runtime, bot.id, id, 'task')
    expectTabPlace(id, 'tab')
  }

  it.each<{ name: string; run: (scenario: Scenario) => Promise<void> }>([
    {
      name: 'person turn that finishes an item',
      run: async (s) => {
        await finishTurn(s)
        await expectKeptAfterTask(s)
      }
    },
    {
      name: 'handoff mail turn that finishes an item',
      run: async (s) => {
        await finishTurn(s, TASK_CHAT, HOST_TEST_THREAD, 'handoff')
        await expectKeptAfterTask(s)
      }
    },
    {
      name: 'restored profile with newer tabbed chats ahead of a tabless finished chat',
      run: async (s) => {
        const { rig: r, store, runtime, bot } = s
        expect(await attachChat(r.host, BG_TASK_CHAT, 'thread-bg')).toMatchObject({ ok: true })
        await background(r, BG_TASK_CHAT)
        addDoneItem(store, bot.id, BG_TASK_CHAT)
        await finishTurn(s)
        await expectKeptAfterTask(s)
        for (const id of newerChats(199)) {
          expect(await attachChat(r.host, id, `thread-${id}`)).toMatchObject({ ok: true })
          await r.host.setSessionTabVisibility(id, true)
          addDoneItem(store, bot.id, id)
        }

        const path = join(tmpDir!, 'bot-items.sqlite')
        await r.quitRestartHostProcess()
        store.dispose()
        itemsStore = BotItemsStore.open(path)
        vi.spyOn(runtime.botItems, 'existingStore').mockResolvedValue(asyncItemsRemote(itemsStore))
        setStructuredAgentSessionHost(r.host)

        expect(r.host.reads.subscriberCount(TASK_CHAT)).toBe(0)
        expect(await closeFinishedBotChatsOnStart(runtime)).toBe(1)
        expectTabPlace(TASK_CHAT, 'tab')
        expectTabPlace(BG_TASK_CHAT, 'closed')
      }
    },
    {
      name: 'three side chats woken by worker reports',
      run: async (s) => {
        const { rig: r } = s
        const threads = [
          { id: TASK_CHAT, thread: HOST_TEST_THREAD },
          { id: testChatId(4), thread: 'thread-worker-one' },
          { id: testChatId(5), thread: 'thread-worker-two' }
        ]
        for (const { id, thread } of threads.slice(1)) {
          expect(await attachChat(r.host, id, thread)).toMatchObject({ ok: true })
          await r.host.setSessionTabVisibility(id, true)
        }
        for (const { id, thread } of threads) {
          await finishTurn(s, id, thread, 'worker_done')
          await closeFinishedBotChat(s.runtime, s.bot.id, id, 'task')
        }
        for (const { id } of threads) {
          expect(r.host.reads.subscriberCount(id)).toBe(0)
          expectTabPlace(id, 'tab')
        }
      }
    },
    {
      name: 'reopen followed by successive turns that finish more items',
      run: async (s) => {
        const { rig: r, runtime, bot, store, advance } = s
        await background(r)
        await r.store.setUserConversationName(TASK_CHAT, 'Fix tab cleanup', 'rename')
        addDoneItem(store, bot.id, TASK_CHAT, 'Earlier work', advance())
        expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
        expectTabPlace(TASK_CHAT, 'closed')
        advance()
        const openMethod = BOT_CHATS_METHODS.find((m) => m.name === 'bots.chats.open')!
        expect(
          await openMethod.handler(
            { bot: bot.name, chatId: TASK_CHAT, focus: false },
            asStub<RpcContext>({ runtime, callerScope: { kind: 'host' } })
          )
        ).toMatchObject({ sessionId: TASK_CHAT, title: 'Fix tab cleanup' })
        for (let turn = 0; turn < 2; turn += 1) {
          await finishTurn(s)
          await expectKeptAfterTask(s)
        }
      }
    },
    {
      name: 'owner and teammate tab lists on a headless host',
      run: async (s) => {
        const { rig: r, runtime, bot, store, tabPeople } = s
        expect(await attachChat(r.host, BG_TASK_CHAT, 'thread-teammate')).toMatchObject({
          ok: true
        })
        await background(r, BG_TASK_CHAT)
        tabPeople.set(BG_TASK_CHAT, ['owner', 'teammate:finish-bot:acct-2'])
        addDoneItem(store, bot.id, BG_TASK_CHAT)
        addDoneItem(store, bot.id, TASK_CHAT)
        expect(r.host.reads.subscriberCount(BG_TASK_CHAT)).toBe(0)
        await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'task')
        await expectKeptAfterTask(s)
        expectTabPlace(BG_TASK_CHAT, 'background')
      }
    },
    {
      name: 'tabless background control',
      run: async ({ rig: r, store, runtime, bot }) => {
        await background(r)
        expectTabPlace(TASK_CHAT, 'background')
        addDoneItem(store, bot.id, TASK_CHAT)
        expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
        expectTabPlace(TASK_CHAT, 'closed')
      }
    },
    {
      name: 'central admission refusal and explicit worker opt-out',
      run: async ({ runtime }) => {
        const options = { runtime, admitClose: () => true }
        expect(await closeStructuredAgentSessionChild(TASK_CHAT, options)).toMatchObject({
          stopped: false
        })
        expectTabPlace(TASK_CHAT, 'tab')
        expect(
          await closeStructuredAgentSessionChild(TASK_CHAT, { ...options, closesHeldTab: true })
        ).toMatchObject({ stopped: true })
        expectTabPlace(TASK_CHAT, 'closed')
      }
    }
  ])('keeps the automatic close boundary for $name', async ({ run }) => {
    let clock = HOST_TEST_NOW
    const scenario = await setup(TASK_CHAT, () => clock)
    const advance = () => (clock = Math.max(clock + 60_000, Date.now() + 60_000))
    await run({ ...scenario, advance })
  })

  it('keeps a finished task chat reopened while its close reads the journal', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT, () => clock)
    const place = () => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)
    await r.host.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    clock += 120_000
    addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR', clock)

    // The person reopens the chat after the close's reopen check, while its send read is in flight.
    const readers = r.host.deps.journalDatabase.readers
    const point = readers.point.bind(readers)
    const reads = vi.spyOn(readers, 'point').mockImplementation(async (request, options) => {
      if (request.operation.kind === 'latest-person-accepted-at') {
        clock += 1_000
        await r.host.setSessionTabVisibility(TASK_CHAT, true)
      }
      return point(request, options)
    })
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(reads).toHaveBeenCalled()
    reads.mockRestore()
    expect(place()).toBe('tab')
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
  })

  it('never closes a chat that owes work, is on screen, or is excluded', async () => {
    const {
      rig: r,
      db: d,
      store,
      bot,
      runtime,
      automations,
      itemWrites,
      setOnItemsRead,
      setLinked,
      setLook
    } = await setup(TASK_CHAT)
    await background(r)
    const reader = readAgentSessionRecordStore()!

    // 1. No items at all -> stays open.
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(sessionTabPlaceCheck(reader)(TASK_CHAT)).toBe('background')

    // 2. One done item + one open item -> stays open.
    addDoneItem(store, bot.id, TASK_CHAT)
    const openUid = addOpenItem(store, bot.id, TASK_CHAT)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    store.close(openUid, 'canceled', 'No longer needed', BOT_ACTOR, undefined)

    // 3. Home chat with all items done -> never closed.
    addDoneItem(store, bot.id, HOME)
    expect(await closeFinishedBotChat(runtime, bot.id, HOME, 'task')).toBe(false)
    expect(sessionTabPlaceCheck(reader)(HOME)).toBe('tab')

    // 4. Thread-linked chat -> skipped.
    setLinked([TASK_CHAT])
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    setLinked([])

    // 5. Look-around background run -> skipped.
    setLook([TASK_CHAT])
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    setLook([])

    // 6. Enabled chat-bound automation -> stays open (disabled one does not block).
    automations.push(makeAuto('auto-1', bot.id, TASK_CHAT, true))
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    automations[0] = makeAuto('auto-1', bot.id, TASK_CHAT, false)

    // 7. Active Run with pending worker -> stays open.
    const run = d.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    const task = d.createTask({ runId: run.id, spec: 'do work' })
    d.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_w1',
      creator: { kind: 'system' },
      maxDepth: 5
    })
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    d.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?").run(run.id)
    d.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(run.id)

    // 7b. Unread direct mail addressed to the chat -> stays open.
    const chatAddr = formatOrcaSessionAddress(TASK_CHAT)
    d.insertMessage({
      id: 'msg-direct-unread',
      from: 'owner',
      to: chatAddr,
      type: 'status',
      priority: 'normal',
      subject: 'Owner update',
      body: 'Use approach B'
    })
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    d.db.prepare("UPDATE messages SET read = 1 WHERE id = 'msg-direct-unread'").run()

    // 7c. Open outgoing direct bot request with no bound Run -> stays open.
    d.db
      .prepare('INSERT INTO open_bot_requests (from_handle, message_id) VALUES (?, ?)')
      .run(chatAddr, 'msg-open-req-1')
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    d.db.prepare("DELETE FROM open_bot_requests WHERE message_id = 'msg-open-req-1'").run()

    // 7d. Item reopened concurrently during async reads -> refused by revision recheck.
    setOnItemsRead(() => itemWrites.bump())
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    setOnItemsRead(undefined)

    // 8. Chat currently on screen (subscriber attached) -> stays open.
    const unsubscribe = await r.host.subscribe({
      id: 'sub-view',
      sessionId: TASK_CHAT,
      emit: () => {}
    })
    expect(r.host.reads.subscriberCount(TASK_CHAT)).toBe(1)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    unsubscribe()
    expect(r.host.reads.subscriberCount(TASK_CHAT)).toBe(0)

    // 9. Active turn (busy) + queued submission -> stays open until idle and queue drained.
    const firstId = await r.workingSend()
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    const queued = r.send('queued follow-up')
    await queued.result
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)

    // First turn settles while the queued submission hands off -> stays open.
    await r.settleAccepted(firstId, 'one')
    let handedId = ''
    await eventually(async () => {
      handedId = await r.handoffId(queued.id)
      expect((await r.submission(handedId))?.handedOverAt).toBeDefined()
    })
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)

    // The follow-up's turn finishes another item; once it settles the chat is idle and closes cleanly.
    addDoneItem(store, bot.id, TASK_CHAT, 'Follow-up')
    await r.settleAccepted(handedId, 'two')
    await eventually(async () => {
      expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
    })
    expect(sessionTabPlaceCheck(reader)(TASK_CHAT)).toBe('closed')
  })

  it('keeps a finished task chat open once a person follows up, until a later turn finishes an item', async () => {
    stampJournalSendsHoursAfterHostClock()
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT)
    await background(r)
    const place = () => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)
    const settle = async (id: string, itemId: string) => {
      await r.settleAccepted(id, itemId)
      await eventually(() => expect(r.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle'))
    }
    // The chat's task finished a minute after it opened, while it was on screen.
    addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR', HOST_TEST_NOW + 60_000)

    // The person asks a follow-up and looks away; its turn ends with the reply unread.
    await settle(await r.workingSend(), 'follow-up')
    // Reads the saved journal without opening the conversation (the start pass sees unloaded chats).
    const opens = vi.spyOn(r.host, 'journalReads')
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(0)
    expect(opens).not.toHaveBeenCalled()
    opens.mockRestore()
    expect(place()).toBe('background')

    // Mail since then is no person's, but the follow-up before it still counts.
    const mail = r.send('worker report', undefined, { internal: true, from: MAIL })
    await mail.result
    await settle(mail.id, 'mail')
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)

    // A later turn that finishes another item closes the chat once it ends.
    const next = await r.workingSend()
    addDoneItem(store, bot.id, TASK_CHAT, 'Second', Date.now())
    await r.settleAccepted(next, 'next')
    await eventually(async () => {
      expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
    })
    expect(place()).toBe('closed')
  })

  it.each([{ unload: false }, { unload: true }])(
    'keeps a task chat when a person send lands while its close waits for the lane (unload: $unload)',
    async ({ unload }) => {
      stampJournalSendsHoursAfterHostClock()
      const { rig: r, store, bot, runtime } = await setup(TASK_CHAT)
      await background(r)
      addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR', HOST_TEST_NOW + 60_000)
      const followUp = await r.workingSend()
      const { lifetime } = r.host.collaboratorsForTests()
      // The follow-up is accepted after the close's early read, while the close waits behind this lane hold.
      let releaseLane!: () => void
      const lane = r.host.serialize(TASK_CHAT, async () => {
        await new Promise<void>((resolve) => (releaseLane = resolve))
        if (unload) {
          await lifetime.stopAgent(TASK_CHAT, { cause: 'evict', resting: true })
        }
      })
      // Queued ahead of the close, the idle release drops the stopped agent's conversation.
      const released = unload ? r.host.releaseIdleSession(TASK_CHAT) : undefined
      const queued = vi.spyOn(r.host, 'close')
      onTestFinished(() => queued.mockRestore())
      const closing = closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')
      await eventually(() => expect(queued).toHaveBeenCalledTimes(1))
      await r.settleAccepted(followUp, 'new-follow-up')
      await eventually(() => expect(r.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle'))
      releaseLane()
      await Promise.all([lane, released])

      expect(await closing).toBe(false)
      expect(r.host.hasSession(TASK_CHAT)).toBe(!unload)
      expectTabPlace(TASK_CHAT, 'background')
    }
  )

  it('keeps an unloaded task chat when the admission journal read fails', async () => {
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT)
    await background(r)
    addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR')
    await r.host.releaseIdleSession(TASK_CHAT)
    expect(r.host.hasSession(TASK_CHAT)).toBe(false)

    const readers = r.host.deps.journalDatabase.readers
    const point = readers.point.bind(readers)
    let personReads = 0
    const read = vi.spyOn(readers, 'point').mockImplementation((request, ...options) => {
      if (request.operation.kind === 'latest-person-accepted-at' && ++personReads === 2) {
        return Promise.reject(new Error('journal became unavailable'))
      }
      return point(request, ...options)
    })
    onTestFinished(() => read.mockRestore())

    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(personReads).toBe(2)
    expectTabPlace(TASK_CHAT, 'background')
  })

  it.each(['mail', 'automation'])(
    'closes a finished task chat after a later %s turn',
    async (kind) => {
      const { rig: r, store, bot, runtime } = await setup(TASK_CHAT)
      await background(r)
      await r.settleAccepted(await r.workingSend(), 'asked')
      await eventually(() => expect(r.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle'))
      addDoneItem(store, bot.id, TASK_CHAT)
      stampJournalSendsHoursAfterHostClock()
      const from = kind === 'mail' ? MAIL : undefined
      const run = from ? undefined : { memorySource: 'Automation Daily' }
      const sent = deliver(r.host, r.host, bot.id, TASK_CHAT, 'check', from, run)
      await eventually(() => expect(r.dispatch.mock.calls.length).toBe(2))
      await r.settleAccepted(r.dispatch.mock.calls[1]![0].clientMessageId, kind)
      await sent
      await eventually(async () => {
        expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
      })
    }
  )

  it('closes quiet background chats after 7 quiet days, never quiet-closes tabbed chats, guards owed work, and restarts the clock on reopen', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, db: d, store, bot, runtime, tabPeople } = await setup(NO_TASK_CHAT, () => clock)
    expect(await attachChat(r.host, BG_TASK_CHAT, 'thread-bg-quiet')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(BG_TASK_CHAT, false, undefined, { background: true })
    expect(await attachChat(r.host, TASK_CHAT, 'thread-open-task')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(TASK_CHAT, true)
    // Open task on TASK_CHAT keeps it open even past 7 quiet days.
    addOpenItem(store, bot.id, TASK_CHAT)
    const reader = readAgentSessionRecordStore()!

    // Recent (< 7 days) chats stay open.
    clock += QUIET_BOT_CHAT_CLOSE_MS - 60_000
    expect(await closeFinishedBotChat(runtime, bot.id, NO_TASK_CHAT, 'quiet')).toBe(false)
    expect(await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'quiet')).toBe(false)

    // Advance past 7 quiet days.
    clock += 120_000

    // Chat with a live viewer stays open.
    const unsubscribe = await r.host.subscribe({
      id: 'sub-quiet-view',
      sessionId: BG_TASK_CHAT,
      emit: () => {}
    })
    expect(await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'quiet')).toBe(false)
    unsubscribe()

    // A background chat a teammate lists in their own tabs stays open.
    tabPeople.set(BG_TASK_CHAT, ['owner', 'teammate:finish-bot:acct-2'])
    expect(await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'quiet')).toBe(false)
    tabPeople.clear()

    // Chat with an active pending worker / Run stays open.
    const run = d.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BG_TASK_CHAT
    })
    const task = d.createTask({ runId: run.id, spec: 'do work' })
    d.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_w2',
      creator: { kind: 'system' },
      maxDepth: 5
    })
    expect(await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'quiet')).toBe(false)
    d.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?").run(run.id)
    d.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(run.id)

    // Host-start pass closes the quiet background chat that owes nothing. Tabbed chats stay open:
    // retiring the tab would drop an unsent phone draft scoped to it.
    const closedCount = await closeFinishedBotChatsOnStart(runtime)
    expect(closedCount).toBe(1)
    expect(sessionTabPlaceCheck(reader)(BG_TASK_CHAT)).toBe('closed')
    expect(sessionTabPlaceCheck(reader)(NO_TASK_CHAT)).toBe('tab')
    expect(await closeFinishedBotChat(runtime, bot.id, NO_TASK_CHAT, 'quiet')).toBe(false)
    expect(sessionTabPlaceCheck(reader)(NO_TASK_CHAT)).toBe('tab')
    expect(sessionTabPlaceCheck(reader)(TASK_CHAT)).toBe('tab')
    expect(sessionTabPlaceCheck(reader)(HOME)).toBe('tab')

    // Reopening a closed quiet chat restarts its 7-day quiet clock.
    await r.host.setSessionTabVisibility(BG_TASK_CHAT, true)
    await r.host.setSessionTabVisibility(BG_TASK_CHAT, false, undefined, { background: true })
    expect(sessionTabPlaceCheck(reader)(BG_TASK_CHAT)).toBe('background')
    expect(await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'quiet')).toBe(false)

    // After another 7 quiet days it closes again, even once a restart left it unloaded with its
    // runtime marked replaced: the close's read must not load it.
    clock += QUIET_BOT_CHAT_CLOSE_MS
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    expect(await closeQuietBotChats(runtime, clock, undefined, 200, null)).toBe(1)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(BG_TASK_CHAT)).toBe('closed')
  })

  it('runs the daily quiet-chat sweep at most once per day without scanning closed history and rotates past blocked chats', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, runtime, setLinked } = await setup(TASK_CHAT, () => clock)
    expect(await attachChat(r.host, NO_TASK_CHAT, 'thread-eligible-after-blocked')).toMatchObject({
      ok: true
    })
    await r.host.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    await r.host.setSessionTabVisibility(NO_TASK_CHAT, false, undefined, { background: true })
    // Tabbed HOME never spends the budget; linked TASK_CHAT is protected and sits ahead of NO_TASK_CHAT.
    setLinked([TASK_CHAT])
    const reader = readAgentSessionRecordStore()!
    const listAllSpy = vi.spyOn(r.host.deps.store, 'listConversations')
    const listVisibleSpy = vi.spyOn(r.host.deps.store, 'listVisibleSessionIds')
    const sweepQuiet = createDailyQuietBotChatSweep(
      runtime,
      QUIET_BOT_CHAT_SWEEP_INTERVAL_MS,
      clock,
      1
    )
    const emptySessions = Object.assign(new Map(), {
      lastActivityAt: () => undefined,
      touch: () => {}
    })
    const idleSweep = new StructuredAgentSessionIdleSweep({
      sessions: emptySessions,
      serialize: async (_id, task) => task(),
      now: () => clock,
      isDisposed: () => false,
      deliveryActive: () => false,
      childWorkOpen: () => false,
      hasOpenDispatch: () => false,
      providerHoldsDispatch: () => false,
      confirmIdle: () => undefined,
      drainProviderEvidence: async () => 'drained',
      store: { getConversation: () => null, replacedRuntime: () => undefined },
      stopAgent: async () => {},
      stopStartingAgent: async () => {},
      startTimed: () => false,
      closeConversation: async () => false,
      logger: r.host.deps.logger,
      onTick: async (now) => {
        await sweepQuiet(now)
      }
    })

    // Within 24h of host start: tick skips quiet sweep without touching the store.
    clock += QUIET_BOT_CHAT_SWEEP_INTERVAL_MS - 1_000
    await idleSweep.tick()
    expect(listVisibleSpy).not.toHaveBeenCalled()
    expect(listAllSpy).not.toHaveBeenCalled()

    // Day 8: first daily pass hits limit=1 on protected TASK_CHAT, never scanning closed history.
    clock += QUIET_BOT_CHAT_CLOSE_MS
    await idleSweep.tick()
    expect(listAllSpy).not.toHaveBeenCalled()
    expect(listVisibleSpy).toHaveBeenCalledTimes(1)
    expect(sessionTabPlaceCheck(reader)(NO_TASK_CHAT)).toBe('background')

    // Another tick 1 hour later does not scan again.
    clock += 60 * 60 * 1000
    await idleSweep.tick()
    expect(listVisibleSpy).toHaveBeenCalledTimes(1)

    // Next day: cursor rotates past the blocked prefix and closes NO_TASK_CHAT.
    clock += QUIET_BOT_CHAT_SWEEP_INTERVAL_MS
    await idleSweep.tick()
    expect(listAllSpy).not.toHaveBeenCalled()
    expect(listVisibleSpy).toHaveBeenCalledTimes(2)
    expect(sessionTabPlaceCheck(reader)(NO_TASK_CHAT)).toBe('closed')
    expect(sessionTabPlaceCheck(reader)(TASK_CHAT)).toBe('background')
    expect(sessionTabPlaceCheck(reader)(HOME)).toBe('tab')
  })

  it('closes stale finished Look around and Tidy-up sessions while keeping the latest finished and running ones', async () => {
    let clock = HOST_TEST_NOW
    const [oldLook, latestLook, oldTidy, latestTidy, runningLook] = [4, 5, 6, 7, 8].map(testChatId)
    const { rig: r, bot, runtime, setLook, bg } = await setup(oldLook, () => clock)
    for (const id of [latestLook, runningLook, oldTidy, latestTidy]) {
      expect(await attachChat(r.host, id, `t-${id}`)).toMatchObject({ ok: true })
      await r.host.setSessionTabVisibility(id, false, undefined, { background: true })
    }
    await r.host.setSessionTabVisibility(oldLook, false, undefined, { background: true })
    setLook([oldLook, latestLook, runningLook])
    bg.tidy = new Set([oldTidy, latestTidy])
    bg.lookRuns = [
      { sessionId: oldLook, startedAt: clock, endedAt: clock + 1_000 },
      { sessionId: latestLook, startedAt: clock + 2_000, endedAt: clock + 3_000 },
      { sessionId: runningLook, startedAt: clock + 4_000 }
    ]
    bg.tidyRuns = [
      { sessionId: oldTidy, startedAt: clock, endedAt: clock + 1_000 },
      { sessionId: latestTidy, startedAt: clock + 2_000, endedAt: clock + 3_000 }
    ]

    clock += QUIET_BOT_CHAT_CLOSE_MS - 60_000
    expect(await closeFinishedBotChat(runtime, bot.id, oldLook, 'quiet')).toBe(false)
    expect(await closeFinishedBotChat(runtime, bot.id, oldTidy, 'quiet')).toBe(false)

    clock += 120_000
    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(2)

    const place = sessionTabPlaceCheck(readAgentSessionRecordStore()!)
    expect(
      [oldLook, oldTidy, latestLook, runningLook, latestTidy, HOME].map((id) => place(id))
    ).toEqual(['closed', 'closed', 'background', 'background', 'background', 'tab'])
  })

  it.each(['startup', 'daily'] as const)(
    'only closes tabless deleted-bot orphans in the %s sweep',
    async (sweep) => {
      let clock = HOST_TEST_NOW
      const [orphanChat, teammateChat, backgroundChat] = [9, 10, 11].map(testChatId)
      const botsRoot = join(tmpdir(), 'orca-test-bots-root')
      const { rig: r, runtime, bg, tabPeople } = await setup(orphanChat, () => clock)
      await r.store.pinLaunchDirectory(orphanChat, join(botsRoot, 'deleted-bot'))
      for (const id of [teammateChat, backgroundChat]) {
        expect(await attachChat(r.host, id, `thread-${id}`)).toMatchObject({ ok: true })
        await background(r, id)
        await r.store.pinLaunchDirectory(id, join(botsRoot, 'deleted-bot'))
      }
      tabPeople.set(teammateChat, ['owner', 'teammate:finish-bot:acct-2'])
      bg.bots = []
      bg.folders = []

      clock += QUIET_BOT_CHAT_CLOSE_MS + 60_000
      const count =
        sweep === 'startup'
          ? await closeFinishedBotChatsOnStart(runtime, botsRoot)
          : await closeQuietBotChats(runtime, clock, undefined, 1, botsRoot)
      expect(count).toBe(1)
      expectTabPlace(orphanChat, 'tab')
      expectTabPlace(teammateChat, 'background')
      expectTabPlace(backgroundChat, 'closed')
    }
  )

  it('counts only finished chats toward the host-start bound', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT, () => clock)
    await background(r)
    addDoneItem(store, bot.id, TASK_CHAT)
    clock += 60_000
    for (const chat of newerChats(201)) {
      expect(await attachChat(r.host, chat, `thread-${chat}`)).toMatchObject({ ok: true })
      await r.host.setSessionTabVisibility(chat, false, undefined, { background: true })
    }
    expect(await attachChat(r.host, BG_TASK_CHAT, 'thread-late')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(BG_TASK_CHAT, false, undefined, { background: true })
    addDoneItem(store, bot.id, BG_TASK_CHAT)

    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(2)
    const place = sessionTabPlaceCheck(readAgentSessionRecordStore()!)
    expect([place(TASK_CHAT), place(BG_TASK_CHAT)]).toEqual(['closed', 'closed'])
  })

  const attachFinishedBackgroundChats = async (
    r: QueuedMessageTestRig,
    store: BotItemsStore,
    botId: string,
    chats: readonly OrcaSessionId[],
    closedAt?: number
  ) => {
    for (const chat of chats) {
      expect(await attachChat(r.host, chat, `thread-${chat}`)).toMatchObject({ ok: true })
      await r.host.setSessionTabVisibility(chat, false, undefined, { background: true })
      addDoneItem(store, botId, chat, 'Ship PR', closedAt)
    }
  }

  it('spends the host-start bound on the most recently used finished chats', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT, () => clock)
    await background(r)
    addDoneItem(store, bot.id, TASK_CHAT)
    clock += 60_000
    await attachFinishedBackgroundChats(r, store, bot.id, newerChats(200))

    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(200)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('background')
  })

  it('does not spend the host-start bound on finished chats a person reopened', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT, () => clock)
    await background(r)
    addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR', clock)
    clock += 60_000
    const reopened = newerChats(200)
    await attachFinishedBackgroundChats(r, store, bot.id, reopened, clock)
    clock += 60_000
    for (const chat of reopened) {
      await r.host.setSessionTabVisibility(chat, true)
      await background(r, chat)
    }

    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(1)
    const place = sessionTabPlaceCheck(readAgentSessionRecordStore()!)
    expect([place(TASK_CHAT), place(reopened[0])]).toEqual(['closed', 'background'])
  })

  it('does not spend the host-start bound on thread-linked chats', async () => {
    const { rig: r, store, bot, runtime, setLinked } = await setup(TASK_CHAT)
    const linked = newerChats(200)
    // Same last use and attached after the linked chats: only the link exclusion lets it close.
    await attachFinishedBackgroundChats(r, store, bot.id, [...linked, BG_TASK_CHAT])
    setLinked(linked)

    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(1)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(BG_TASK_CHAT)).toBe('closed')
  })
})
