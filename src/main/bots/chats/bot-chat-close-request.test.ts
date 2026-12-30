import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import type { BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_CHATS_CLOSE_METHOD } from '../../runtime/rpc/methods/bots/chats/chats-close'
import { botAnswerPayload } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-answer'
import { BotItemWriteRevisions } from '../items/bot-item-write-revisions'
import { BotItemsStore } from '../items/bot-items-store'
import type { TabPerson } from '../team-share/teammate-rules'
import {
  addOpenItem,
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  BOT_ACTOR,
  botLoc,
  HOME,
  makeAuto,
  makeBot,
  TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'

const OTHER_HOME = testChatId(50)
const MATE_CHAT = testChatId(51)
const MATE: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-mate',
  name: 'Mate',
  workspaceId: null,
  role: 'member'
}

describe('orca bot chats close', () => {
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

  async function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-close-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(),
      restartable: true,
      recoveryCapsule: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    )
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    const other: Bot = {
      ...makeBot(OTHER_HOME),
      id: 'bot-other',
      name: 'Other Bot',
      folderWorkspaceId: 'fw-other'
    }
    const bots = [makeBot(HOME), other]
    for (const [id, location] of [
      [HOME, botLoc()],
      [OTHER_HOME, botLoc(folderWorkspaceKey('fw-other'))]
    ] as const) {
      expect(await attachChat(r.host, id, `thread-${id}`, location)).toMatchObject({ ok: true })
      await r.host.tabs.setSessionTabVisibility(id, true)
    }
    const automations: Automation[] = []
    const linked = new Set<string>()
    const pinned = new Set<string>()
    const tabPeople = new Map<string, TabPerson[]>()
    const itemWrites = new BotItemWriteRevisions()
    /** What happens after the agent stopped, before its tab goes. */
    const beforeTabGoes: { run?: () => Promise<unknown>; keepTab?: boolean } = {}
    const runtime = asRuntime({
      parts: {
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          getExternalConversationSeam: () => ({
            linkForSession: (id: string) => (linked.has(id) ? { sessionId: id } : undefined)
          }),
          botItems: {
            itemWrites,
            existingStore: async () => asyncItemsRemote(store)
          },
          records: { list: () => bots, assertEnabled: () => {} }
        },
        records: {
          teammateOfTerminalHandle: (handle: string) =>
            handle === 'mate-terminal' ? { botId: 'bot-2100', accountId: 'acct-mate' } : null
        },
        host: {
          requireStore: () => ({
            getWorkspaceSession: () => ({
              unifiedTabs: {
                [botLoc().workspaceId]: [...pinned].map((entityId) => ({
                  contentType: 'agent-session',
                  entityId,
                  isPinned: true
                }))
              }
            })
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
          captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
          currentLocalStructuredSessionPresentation: () => null,
          retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
          removeCapturedStructuredSessionSavedTabs: vi.fn()
        },
        tabClose: {
          closeChatTabs: async () => {
            await beforeTabGoes.run?.()
            return { hostList: !beforeTabGoes.keepTab }
          }
        },
        commands: { automations: { list: () => automations, listRuns: () => [] } }
      }
    })
    /** Runs the command from `from` (else the owner's own terminal). */
    const request = async (
      chatIds: string[],
      from?: OrcaSessionId,
      terminalHandle?: string,
      dropHandoffs = false
    ) => {
      const { chats } = await BOT_CHATS_CLOSE_METHOD.handler(
        {
          bot: 'Finish Bot',
          chatIds,
          ...(from ? { callerSessionId: from } : {}),
          ...(dropHandoffs ? { dropHandoffs } : {})
        },
        asStub<RpcContext>({
          runtime,
          caller: { kind: 'local-cli' },
          callerScope: { kind: 'host' },
          ...(terminalHandle ? { orchestrationCompatibilityEvidence: { terminalHandle } } : {})
        })
      )
      return chats
    }
    const close = async (...args: Parameters<typeof request>) =>
      (await request(...args)).map((chat) =>
        chat.status === 'refused' ? chat.reason : chat.status
      )
    const place = (id: string) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
    const pauseDropAfterRetirement = async () => {
      const readers = r.host.deps.journalDatabase.readers
      const point = readers.point.bind(readers)
      const reading = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const read = vi.spyOn(readers, 'point').mockImplementation(async (query, options) => {
        const result = await point(query, options)
        if (
          query.sessionId === TASK_CHAT &&
          query.operation.kind === 'input-read' &&
          query.operation.operation.kind === 'recoverable-submissions' &&
          place(TASK_CHAT) === 'closed'
        ) {
          read.mockRestore()
          reading.resolve()
          await resume.promise
        }
        return result
      })
      const pending = request([TASK_CHAT], HOME, undefined, true)
      await reading.promise
      return () => {
        resume.resolve()
        return pending
      }
    }
    return {
      r,
      d,
      store,
      bots,
      automations,
      linked,
      pinned,
      tabPeople,
      beforeTabGoes,
      itemWrites,
      pauseDropAfterRetirement,
      request,
      drop: () => close([TASK_CHAT], HOME, undefined, true),
      close,
      place
    }
  }

  function send(
    d: OrchestrationDb,
    id: string,
    {
      from = TASK_CHAT,
      to = OTHER_HOME,
      purpose = 'handoff',
      read = true,
      answersRequest,
      runId,
      viaRun
    }: {
      from?: OrcaSessionId
      to?: OrcaSessionId
      purpose?: 'question' | 'handoff'
      read?: boolean
      answersRequest?: string
      runId?: string
      viaRun?: boolean
    } = {}
  ) {
    const fromBotId = from === OTHER_HOME ? 'bot-other' : 'bot-2100'
    const toBotId = to === OTHER_HOME ? 'bot-other' : 'bot-2100'
    d.botRequests.admitBotRequest({
      rootKey: answersRequest ?? id,
      fromBotId,
      toBotId,
      purpose,
      depth: answersRequest ? 2 : 1,
      record: JSON.stringify({ fromBotId, toBotId, purpose, answersRequest, askers: [] }),
      message: {
        id,
        from: formatOrcaSessionAddress(from),
        to: viaRun ? `run:${runId}` : formatOrcaSessionAddress(to),
        subject: id,
        type: purpose,
        runId
      }
    })
    if (read) {
      d.inbox.markAsRead([id], { kind: 'session', sessionId: to })
    }
  }

  it("only gives up the closing chat's read handoffs and preserves an answer racing the close", async () => {
    const { d, close, drop, beforeTabGoes, place } = await setup()
    send(d, 'waiting')
    send(d, 'racing')
    send(d, 'sibling', { from: HOME })
    send(d, 'incoming', { from: OTHER_HOME, to: TASK_CHAT })
    await close([TASK_CHAT])
    expect(place(TASK_CHAT)).toBe('tab')
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBeNull()
    const original = d.inbox.getMessageById('racing')!
    beforeTabGoes.run = async () =>
      d.messages.insertMessage({
        from: original.to_handle,
        to: original.from_handle,
        subject: 'Done',
        replyTo: original.id,
        threadId: original.id,
        payload: botAnswerPayload(d, original, false, { to: original.from_handle })
      })
    await drop()
    expect(place(TASK_CHAT)).toBe('background')
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBeNull()
    const mail = d.inbox.getUnreadMessages(original.from_handle)
    expect(mail).toMatchObject([{ subject: 'Done' }])
    d.inbox.markAsRead([mail[0]!.id], { kind: 'session', sessionId: TASK_CHAT })
    beforeTabGoes.run = undefined
    expect(await drop()).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBe('unanswered')
    expect(d.botRequestOutcomes.getBotRequestOutcome('racing')).toBe('answered')
    expect(d.botRequestOutcomes.getBotRequestOutcome('sibling')).toBeNull()
    expect(d.botRequestOutcomes.getBotRequestOutcome('incoming')).toBeNull()
    expect(d.inbox.getMessageById('waiting')?.read).toBe(1)
    expect(d.db.prepare('SELECT id FROM messages WHERE read = 0').all()).toEqual([])
  })

  it('rolls back a failed drop for retry without losing the other batch results', async () => {
    const { r, d, close, drop, place } = await setup()
    const first = testChatId(52)
    await attachChat(r.host, first, 'first')
    await r.host.tabs.setSessionTabVisibility(first, true)
    send(d, 'one')
    send(d, 'two')
    d.db.exec(`CREATE TRIGGER fail_second_outcome BEFORE INSERT ON bot_request_outcomes
      WHEN EXISTS (SELECT 1 FROM bot_request_outcomes)
      BEGIN SELECT RAISE(ABORT, 'write failed'); END`)
    expect(await close([first, TASK_CHAT, first], HOME, undefined, true)).toEqual([
      'closed',
      expect.stringContaining('could not drop'),
      'already-closed'
    ])
    expect(place(TASK_CHAT)).toBe('background')
    expect(
      d.db.prepare('SELECT message_id FROM open_bot_requests ORDER BY message_id').all()
    ).toEqual([{ message_id: 'one' }, { message_id: 'two' }])
    d.db.exec('DROP TRIGGER fail_second_outcome')
    expect(await drop()).toEqual(['closed'])
    expect(d.db.prepare('SELECT * FROM open_bot_requests').all()).toEqual([])
  })

  it('retries a closed chat after both handoff settlement and mail restoration fail', async () => {
    const { r, d, store, request, close, drop, place } = await setup()
    send(d, 'waiting')
    d.db.exec(`CREATE TRIGGER fail_outcome BEFORE INSERT ON bot_request_outcomes
      BEGIN SELECT RAISE(ABORT, 'write failed'); END`)
    const setVisibility = r.store.setSessionTabVisibility.bind(r.store)
    const visibility = vi
      .spyOn(r.store, 'setSessionTabVisibility')
      .mockImplementation((...args) => {
        if (args[3]?.background) {
          return Promise.reject(new Error('restore failed'))
        }
        return setVisibility(...args)
      })
    const results = await request([TASK_CHAT, HOME], HOME, undefined, true)
    visibility.mockRestore()
    d.db.exec('DROP TRIGGER fail_outcome')
    expect(results).toMatchObject([{ status: 'refused' }, { status: 'refused' }])
    expect(place(TASK_CHAT)).toBe('closed')
    expect(await close([TASK_CHAT])).toEqual(['already-closed'])
    expect(d.db.prepare('SELECT message_id FROM open_bot_requests').all()).toEqual([
      { message_id: 'waiting' }
    ])

    const readItems = store.openInChats.bind(store)
    vi.spyOn(store, 'openInChats').mockImplementationOnce((...args) => {
      send(d, 'arrived')
      return readItems(...args)
    })
    expect(await request([TASK_CHAT], HOME, undefined, true)).toMatchObject([{ status: 'refused' }])
    expect(place(TASK_CHAT)).toBe('closed')
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBeNull()
    expect(d.botRequestOutcomes.getBotRequestOutcome('arrived')).toBeNull()
    d.botRequestOutcomes.recordBotAnswer('arrived')

    expect(await drop()).toEqual(['closed'])
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBe('unanswered')
    expect(d.botRequestOutcomes.getBotRequestOutcome('arrived')).toBe('answered')
    expect(d.db.prepare('SELECT message_id FROM open_bot_requests').all()).toEqual([])
    expect(place(TASK_CHAT)).toBe('closed')
    expect(await drop()).toEqual(['already-closed'])
    expect(d.db.prepare('SELECT id FROM messages WHERE read = 0').all()).toEqual([])
  })

  it('keeps a later full close intact when the original drop fails after a reopen', async () => {
    const { r, d, place, itemWrites, pauseDropAfterRetirement, drop } = await setup()
    send(d, 'waiting')
    const resume = await pauseDropAfterRetirement()
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    expect(place(TASK_CHAT)).toBe('tab')
    send(d, 'new')
    expect(await drop()).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
    itemWrites.bump()
    expect(await resume()).toMatchObject([{ status: 'refused' }])
    expect(place(TASK_CHAT)).toBe('closed')
    expect(d.botRequestOutcomes.getBotRequestOutcome('new')).toBe('unanswered')
  })

  it('leaves settlement to the later close after a reopen', async () => {
    const { r, d, pauseDropAfterRetirement } = await setup()
    send(d, 'waiting')
    const first = await pauseDropAfterRetirement()
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    const second = await pauseDropAfterRetirement()
    const stale = await first()
    const outcome = d.botRequestOutcomes.getBotRequestOutcome('waiting')
    expect(await second()).toMatchObject([{ status: 'closed' }])
    expect(outcome).toBeNull()
    expect(stale).toMatchObject([{ status: 'refused' }])
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBe('unanswered')
  })

  it('restores mail after a rename but checks for a reopen at the restore write', async () => {
    const { r, d, place, itemWrites, pauseDropAfterRetirement, drop } = await setup()
    send(d, 'waiting')
    const resume = await pauseDropAfterRetirement()
    await r.store.setConversationName(TASK_CHAT, 'Renamed')
    itemWrites.bump()
    expect(await resume()).toMatchObject([{ status: 'refused' }])
    expect(place(TASK_CHAT)).toBe('background')
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBeNull()

    const retry = await pauseDropAfterRetirement()
    itemWrites.bump()
    const write = r.store.setSessionTabVisibility.bind(r.store)
    let later: string[] | undefined
    vi.spyOn(r.store, 'setSessionTabVisibility').mockImplementationOnce(async (...args) => {
      await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
      later = await drop()
      return write(...args)
    })
    expect(await retry()).toMatchObject([{ status: 'refused' }])
    expect(later).toEqual(['closed'])
    expect(place(TASK_CHAT)).toBe('closed')
  })

  it('only accepts a local Run belonging to the receiving bot and protects a late worker', async () => {
    const { d, drop, place, beforeTabGoes } = await setup()
    const run = d.runs.createRun({
      objective: 'review',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: OTHER_HOME
    })
    send(d, 'routed', { viaRun: true, runId: run.id })
    send(d, 'wrong-bot', { viaRun: true, runId: run.id, to: HOME })
    await drop()
    expect(place(TASK_CHAT)).toBe('tab')
    expect(d.botRequestOutcomes.getBotRequestOutcome('wrong-bot')).toBeNull()
    d.botRequestOutcomes.recordBotAnswer('wrong-bot')
    beforeTabGoes.run = async () => {
      const task = d.tasks.createTask({ runId: run.id, spec: 'finish handoff' })
      const worker = d.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_w1',
        creator: { kind: 'system' },
        maxDepth: 5
      })
      d.db
        .prepare("UPDATE dispatch_contexts SET handoff_message_id = 'routed' WHERE id = ?")
        .run(worker.id)
    }
    await drop()
    expect(place(TASK_CHAT)).toBe('background')
    expect(d.botRequestOutcomes.getBotRequestOutcome('routed')).toBeNull()
    expect(d.inbox.getUnreadMessages(formatOrcaSessionAddress(HOME))).toEqual([])
    beforeTabGoes.run = undefined
    d.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?").run(run.id)
    d.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(run.id)
    expect(await drop()).toEqual(['closed'])
    expect(d.botRequestOutcomes.getBotRequestOutcome('routed')).toBe('unanswered')
  })

  it('keeps every handoff until the other work is settled and the tab really closes', async () => {
    const { d, store, beforeTabGoes, drop, place, linked } = await setup()
    const run = d.runs.createRun({
      objective: 'review',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    send(d, 'waiting', { runId: run.id })
    const stays = async () => {
      await drop()
      expect(place(TASK_CHAT)).toBe('tab')
      expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBeNull()
    }
    const task = d.tasks.createTask({ runId: run.id, spec: 'do work' })
    d.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_w1',
      creator: { kind: 'system' },
      maxDepth: 5
    })
    await stays()
    d.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE run_id = ?").run(run.id)
    d.db.prepare("UPDATE tasks SET status = 'completed' WHERE run_id = ?").run(run.id)

    send(d, 'unread', { read: false })
    await stays()
    expect(d.inbox.getMessageById('unread')?.read).toBe(0)
    d.inbox.markAsRead(['unread'], { kind: 'session', sessionId: OTHER_HOME })
    send(d, 'question', { purpose: 'question' })
    await stays()
    d.botRequestOutcomes.recordBotAnswer('question')
    const mail = d.messages.insertMessage({
      from: 'owner',
      to: formatOrcaSessionAddress(TASK_CHAT),
      subject: 'Wait'
    })
    await stays()
    d.inbox.markAsRead([mail.id], { kind: 'session', sessionId: TASK_CHAT })
    linked.add(TASK_CHAT)
    await stays()
    linked.clear()

    const readItems = store.openInChats.bind(store)
    vi.spyOn(store, 'openInChats').mockImplementationOnce((...args) => {
      send(d, 'arrived')
      return readItems(...args)
    })
    await stays()
    expect(d.botRequestOutcomes.getBotRequestOutcome('arrived')).toBeNull()
    beforeTabGoes.keepTab = true
    await stays()
    beforeTabGoes.keepTab = false
    expect(await drop()).toEqual(['closed'])
    expect(d.botRequestOutcomes.getBotRequestOutcome('waiting')).toBe('unanswered')
  })

  it('never detaches either end of a delegated request', async () => {
    const { d, drop, place, beforeTabGoes } = await setup()
    send(d, 'parent')
    beforeTabGoes.run = async () =>
      send(d, 'child', { from: OTHER_HOME, to: HOME, answersRequest: 'parent' })
    await drop()
    expect(place(TASK_CHAT)).toBe('background')
    expect(d.inbox.getUnreadMessages(formatOrcaSessionAddress(HOME))).toEqual([])
    expect(d.botRequestOutcomes.getBotRequestOutcome('parent')).toBeNull()
    beforeTabGoes.run = undefined
    d.botRequestOutcomes.recordBotAnswer('child')
    send(d, 'incoming', { from: OTHER_HOME, to: TASK_CHAT })
    send(d, 'forwarded', { answersRequest: 'incoming' })
    await drop()
    expect(place(TASK_CHAT)).toBe('background')
    expect(d.botRequestOutcomes.getBotRequestOutcome('forwarded')).toBeNull()
  })

  it('leaves every chat that is still needed open, and says why', async () => {
    const { r, store, automations, tabPeople, close, place } = await setup()
    expect(await close([HOME])).toEqual(['It is a Home Chat.'])
    expect(await close([TASK_CHAT], TASK_CHAT)).toEqual(['It is the chat you are asking from.'])

    automations.push(makeAuto('auto', 'bot-2100', TASK_CHAT, false))
    expect(await close([TASK_CHAT])).toEqual(['An automation runs in it.'])
    automations.length = 0

    const item = addOpenItem(store, 'bot-2100', TASK_CHAT)
    expect(await close([TASK_CHAT])).toEqual(['It has open items.'])
    store.close(item, 'canceled', 'No longer needed', BOT_ACTOR, undefined)

    tabPeople.set(TASK_CHAT, ['owner', 'teammate:finish-bot:acct-mate'])
    expect(await close([TASK_CHAT])).toEqual(['A teammate has it open.'])
    tabPeople.clear()

    const leave = await r.host.subscribe({ id: 'viewer', sessionId: TASK_CHAT, emit: () => {} })
    expect(await close([TASK_CHAT])).toEqual(['Someone is looking at it.'])
    leave()

    const turn = await r.workingSend()
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    await r.settleAccepted(turn, 'done')
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)
    expect(place(TASK_CHAT)).toBe('tab')

    // One that stays open does not hold up the others.
    expect(await close([HOME, `chat:${TASK_CHAT}`, TASK_CHAT])).toEqual([
      'It is a Home Chat.',
      'closed',
      'already-closed'
    ])
    expect(place(TASK_CHAT)).toBe('closed')
  })

  it('only closes the tab of a chat that answers another app, which still takes mail', async () => {
    const { r, linked, pinned, close, place } = await setup()
    linked.add(TASK_CHAT)
    const turn = await r.workingSend()
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
    await r.settleAccepted(turn, 'done')

    const holds = vi.spyOn(r.host.deps.recoveryCapsule!, 'holds')
    holds.mockResolvedValueOnce(true)
    expect(await close([TASK_CHAT])).toEqual(['It has work to continue after a restart.'])
    holds.mockRejectedValueOnce(new Error('unreadable'))
    expect(await close([TASK_CHAT, HOME])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.',
      'It is a Home Chat.'
    ])
    let late: Awaited<ReturnType<typeof r.workingSend>> | undefined
    holds.mockImplementationOnce(async () => {
      late = await r.workingSend()
      return false
    })
    expect(await close([TASK_CHAT])).toEqual([
      'It is working, has a message waiting, or waits for an answer.'
    ])
    await r.settleAccepted(late!, 'done')
    pinned.add(TASK_CHAT)
    expect(await close([TASK_CHAT])).toEqual(['Its tab is pinned. Unpin it in Orca first.'])
    pinned.clear()
    expect(place(TASK_CHAT)).toBe('tab')

    expect(await close([TASK_CHAT, TASK_CHAT])).toEqual(['tab-closed', 'already-closed'])
    // Not 'closed': mail to a closed chat waits, so results for its next message would not arrive.
    expect(place(TASK_CHAT)).toBe('background')
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)

    // Not loaded, but another owner still claims it.
    await r.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    await r.host.close(TASK_CHAT, 'evict')
    const settled = r.store.getConversation(TASK_CHAT)!
    vi.spyOn(r.store, 'getConversation').mockReturnValue({
      ...settled,
      ownerObservation: { ...settled.ownerObservation, claimStatus: 'live' }
    })
    expect(await close([TASK_CHAT])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
  })

  it('leaves a loaded chat open when an owner claims it during the close read', async () => {
    const { r, close, place } = await setup()
    await r.host.close(TASK_CHAT, 'evict')
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    await r.host.conversation(TASK_CHAT)
    const { reads } = r.host.collaboratorsForTests().sessions.get(TASK_CHAT)!.journal
    const readInput = reads.input
    vi.spyOn(reads, 'input').mockImplementationOnce(async (...args) => {
      const answer = await readInput(...args)
      const settled = r.store.getConversation(TASK_CHAT)!
      vi.spyOn(r.store, 'getConversation').mockReturnValue({
        ...settled,
        ownerObservation: { ...settled.ownerObservation, claimStatus: 'live' }
      })
      return answer
    })
    expect(await close([TASK_CHAT])).toEqual([
      'Orca cannot tell yet whether it is working. Try again.'
    ])
    expect(place(TASK_CHAT)).toBe('tab')
  })

  it("closes another of the owner's bots' chats, and never across to or from a teammate", async () => {
    const { r, d, bots, close, place } = await setup()
    d.botConversationActsFor.recordBotConversationActsFor(MATE_CHAT, { actsFor: [MATE] })
    expect(await attachChat(r.host, MATE_CHAT, 'thread-mate')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(MATE_CHAT, true)
    bots[0] = {
      ...bots[0]!,
      shares: [
        {
          kind: 'account',
          shareId: 'share-mate',
          accountId: 'acct-mate',
          name: 'Mate',
          email: 'mate@example.com',
          addedAt: 1,
          acceptedAt: 2
        }
      ]
    }
    expect(await close([MATE_CHAT], OTHER_HOME)).toEqual(["It is a teammate's chat."])
    await expect(close([TASK_CHAT], MATE_CHAT)).rejects.toThrow("Only the owner's own bots")
    send(d, 'private')
    await expect(close([TASK_CHAT], OTHER_HOME, 'mate-terminal', true)).rejects.toThrow(
      "Only the owner's own bots"
    )
    expect(place(TASK_CHAT)).toBe('tab')
    expect(d.botRequestOutcomes.getBotRequestOutcome('private')).toBeNull()
    d.botRequestOutcomes.recordBotAnswer('private')
    expect(await close([TASK_CHAT], OTHER_HOME)).toEqual(['closed'])
  })
})
