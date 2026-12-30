import {
  BOT_WORK_CHOICE_DEFAULTS,
  type BotWorkChoices
} from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { closeFinishedBotChat, QUIET_BOT_CHAT_CLOSE_MS } from './bot-finished-chat-close'
import { closeFinishedBotChatsOnStart, closeQuietBotChats } from './bot-finished-chat-sweeps'
import { BotItemWriteRevisions } from '../items/bot-item-write-revisions'
import { BotItemsStore } from '../items/bot-items-store'
import type { TabPerson } from '../team-share/teammate-rules'
import {
  addDoneItem,
  addOpenItem,
  asRuntime,
  asyncItemsRemote,
  attachChat,
  BG_TASK_CHAT,
  BOT_ACTOR,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeAuto,
  makeBot,
  NO_TASK_CHAT,
  TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'
import { withCatalogReads } from '../../runtime/construction/test-context/catalog-reads-fixture'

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
    await r.host.tabs.setSessionTabVisibility(sessionId, true)
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    const automations: Automation[] = []
    const itemWrites = new BotItemWriteRevisions()
    let onItemsRead: (() => void) | undefined
    let linkedSessions = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    let lookSessions = new Set<string>()
    const emptyRuns = (): { sessionId: string; startedAt: number; endedAt?: number }[] => []
    let choices: BotWorkChoices = BOT_WORK_CHOICE_DEFAULTS
    const bg = {
      tidy: new Set<string>(),
      lookRuns: emptyRuns(),
      tidyRuns: emptyRuns(),
      bots: [bot],
      folders: [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }]
    }
    const records = { list: () => bg.bots, assertEnabled: () => {}, workChoices: () => choices }
    const existingStore = async () => asyncItemsRemote(store, () => onItemsRead?.())
    const runtime = asRuntime({
      parts: {
        bots: {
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
          botItems: { itemWrites, existingStore },
          records
        },
        host: {
          requireStore: () =>
            withCatalogReads({
              getFolderWorkspaces: () => bg.folders,
              getBots: () => bg.bots,
              getBotsIncludingPending: () => bg.bots
            })
        },
        orchestration: {
          getExistingOrchestrationDb: () => d,
          getOrchestrationDb: () => d
        },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        chats: {
          chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
          chatTabPersonOf: () => 'owner' as const,
          teammateChatTabSessionIds: () =>
            new Set(
              [...tabPeople].flatMap(([id, held]) => (held.some((p) => p !== 'owner') ? [id] : []))
            ),
          captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
          currentLocalStructuredSessionPresentation: () => null,
          retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
          removeCapturedStructuredSessionSavedTabs: vi.fn(),
          publishStructuredAgentSessionTab: async ({ sessionId: sid }: { sessionId: string }) => {
            await r.host.tabs.setSessionTabVisibility(sid, true)
          },
          focusLaunchedChatInHostWindow: vi.fn()
        },
        tabClose: { closeChatTabs: async () => ({ hostList: true }) },
        commands: { automations: { list: () => automations } }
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
      setChoices: (next: BotWorkChoices) => {
        choices = next
      },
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
    r.host.tabs.setSessionTabVisibility(id, false, undefined, { background: true })

  const expectTabPlace = (
    id: OrcaSessionId,
    place: ReturnType<ReturnType<typeof sessionTabPlaceCheck>>
  ) => expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)).toBe(place)

  it('leaves a finished task chat open while its bot has auto-close off', async () => {
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT)
    await background(r)
    addDoneItem(store, bot.id, TASK_CHAT)
    bot.chatAutoClose = 'off'

    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('background')

    bot.chatAutoClose = 'on-item-done'
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
  })

  it('closes a chat that reported done even when it never held an item', async () => {
    const { rig: r, bot, runtime } = await setup(TASK_CHAT)
    await background(r)

    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'report')).toBe(true)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('closed')
  })

  it('keeps a chat that reported done open while an item of it is open or auto-close is off', async () => {
    const { store, bot, runtime } = await setup(TASK_CHAT)
    addOpenItem(store, bot.id, TASK_CHAT)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'report')).toBe(false)

    const { bot: other, runtime: otherRuntime } = await setup(TASK_CHAT)
    other.chatAutoClose = 'off'
    expect(await closeFinishedBotChat(otherRuntime, other.id, TASK_CHAT, 'report')).toBe(false)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('tab')
  })

  it('commits retirement cleanly for a tabless background task chat', async () => {
    const { rig: r, store, bot, runtime } = await setup(TASK_CHAT)
    expect(await attachChat(r.host, BG_TASK_CHAT, 'thread-bg')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(BG_TASK_CHAT, false, undefined, { background: true })
    const reader = readAgentSessionRecordStore()!
    expect(sessionTabPlaceCheck(reader)(BG_TASK_CHAT)).toBe('background')
    addDoneItem(store, bot.id, BG_TASK_CHAT)

    expect(await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'task')).toBe(true)

    expect(r.store.isSessionInBackground(BG_TASK_CHAT)).toBe(false)
    expect(sessionTabPlaceCheck(reader)(BG_TASK_CHAT)).toBe('closed')
  })

  it('leaves finished chats open in the host-start pass while auto-close is off', async () => {
    const { store, bot, runtime } = await setup(TASK_CHAT)
    addDoneItem(store, bot.id, TASK_CHAT)
    bot.chatAutoClose = 'off'

    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(0)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(TASK_CHAT)).toBe('tab')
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

    // 5b. A job its tools left running -> stays open.
    r.host.deps.readDetachedJobs = async () => 'running'
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    delete r.host.deps.readDetachedJobs

    // 6. Enabled chat-bound automation -> stays open (disabled one does not block).
    automations.push(makeAuto('auto-1', bot.id, TASK_CHAT, true))
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    automations[0] = makeAuto('auto-1', bot.id, TASK_CHAT, false)

    // 7. Active Run with pending worker -> stays open.
    const run = d.runs.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    const task = d.tasks.createTask({ runId: run.id, spec: 'do work' })
    d.dispatches.createDispatchContext({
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
    d.messages.insertMessage({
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

  // Its last message may ask the owner something no item holds.
  it('never closes a finished task chat of a bot that asks in chat only', async () => {
    const { rig: r, store, bot, runtime, setChoices } = await setup(TASK_CHAT)
    await background(r)
    addDoneItem(store, bot.id, TASK_CHAT)
    setChoices({ ...BOT_WORK_CHOICE_DEFAULTS, questions: 'chat' })
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expectTabPlace(TASK_CHAT, 'background')
    setChoices(BOT_WORK_CHOICE_DEFAULTS)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
  })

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

  it('closes quiet background chats after 7 quiet days, never quiet-closes tabbed chats, guards owed work, and restarts the clock on reopen', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, db: d, store, bot, runtime, tabPeople } = await setup(NO_TASK_CHAT, () => clock)
    expect(await attachChat(r.host, BG_TASK_CHAT, 'thread-bg-quiet')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(BG_TASK_CHAT, false, undefined, { background: true })
    expect(await attachChat(r.host, TASK_CHAT, 'thread-open-task')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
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
    const run = d.runs.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BG_TASK_CHAT
    })
    const task = d.tasks.createTask({ runId: run.id, spec: 'do work' })
    d.dispatches.createDispatchContext({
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
    await r.host.tabs.setSessionTabVisibility(BG_TASK_CHAT, true)
    await r.host.tabs.setSessionTabVisibility(BG_TASK_CHAT, false, undefined, { background: true })
    expect(sessionTabPlaceCheck(reader)(BG_TASK_CHAT)).toBe('background')
    expect(await closeFinishedBotChat(runtime, bot.id, BG_TASK_CHAT, 'quiet')).toBe(false)

    // After another 7 quiet days it closes again, even once a restart left it unloaded with its
    // runtime marked replaced: the close's read must not load it.
    clock += QUIET_BOT_CHAT_CLOSE_MS
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    expect(await closeQuietBotChats(runtime, clock, undefined, 200, null)).toBe(1)
    expectTabPlace(BG_TASK_CHAT, 'closed')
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
})
