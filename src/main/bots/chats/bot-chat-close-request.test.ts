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
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '#shared/agent-session/journal/agent-session-journal-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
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
const SENDER = testChatId(52)
const OWING = 'It has running workers, unread mail or an unanswered request.'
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
    /** What happens after the agent stopped, before its tab goes. */
    const beforeTabGoes: { run?: () => Promise<unknown> } = {}
    const runtime = asRuntime({
      parts: {
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          getExternalConversationSeam: () => ({
            linkForSession: (id: string) => (linked.has(id) ? { sessionId: id } : undefined)
          }),
          botItems: {
            itemWrites: new BotItemWriteRevisions(),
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
        mail: { notifyMessageArrived: () => {} },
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
            return { hostList: true }
          }
        },
        commands: { automations: { list: () => automations, listRuns: () => [] } }
      }
    })
    /** Runs the command from `from` (else the owner's own terminal): each chat's status or reason. */
    const close = async (chatIds: string[], from?: OrcaSessionId, terminalHandle?: string) => {
      const { chats } = await BOT_CHATS_CLOSE_METHOD.handler(
        { bot: 'Finish Bot', chatIds, ...(from ? { callerSessionId: from } : {}) },
        asStub<RpcContext>({
          runtime,
          caller: { kind: 'local-cli' },
          callerScope: { kind: 'host' },
          ...(terminalHandle ? { orchestrationCompatibilityEvidence: { terminalHandle } } : {})
        })
      )
      return chats.map((chat) => (chat.status === 'refused' ? chat.reason : chat.status))
    }
    const place = (id: string) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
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
      close,
      place
    }
  }

  /** SENDER hands jobs to TASK_CHAT, which reads them; its turns and workers are set by hand. */
  async function handingOver() {
    const rigged = await setup()
    const { r, d } = rigged
    expect(await attachChat(r.host, SENDER, 'thread-sender')).toMatchObject({ ok: true })
    await r.host.tabs.setSessionTabVisibility(SENDER, true)
    const handoff = (id: string, from: OrcaSessionId, to: OrcaSessionId, extra = {}) => {
      d.botRequests.admitBotRequest({
        rootKey: id,
        fromBotId: 'bot-2100',
        toBotId: 'bot-2100',
        purpose: 'handoff',
        depth: 1,
        record: JSON.stringify({
          fromBotId: 'bot-2100',
          fromBotName: 'Finish Bot',
          toBotId: 'bot-2100',
          toBotName: 'Finish Bot',
          purpose: 'handoff',
          depth: 1,
          askers: [],
          request: null,
          conversation: null,
          ...extra
        }),
        message: {
          id,
          from: formatOrcaSessionAddress(from),
          to: formatOrcaSessionAddress(to),
          subject: id,
          type: 'handoff'
        }
      })
      d.inbox.markAsReadAndDelivered([id], { kind: 'session', sessionId: to })
      return id
    }
    const startWorker = () => {
      const { id: runId } = d.runs.createRun({
        objective: 'other work',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: TASK_CHAT
      })
      const { dispatch } = d.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: TASK_CHAT },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: d.tasks.createTask({ runId, spec: 'other work' }).id,
        startOptions: {}
      })
      return () =>
        d.db
          .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
          .run(dispatch.id)
    }
    const turn = (
      turnId: string,
      state: 'running' | 'completed',
      outcome: 'success' | 'failure' = 'success',
      chat = TASK_CHAT
    ) =>
      r
        .journal(chat)
        .appendItem(
          { provider: 'codex', threadId: 'thread', turnId, ordinal: 0 },
          state === 'running'
            ? { kind: 'turn', turnId, state }
            : { kind: 'turn', turnId, state, outcome },
          {
            fence: r.store.requireWritableRecord(chat).lease.runtimeFence,
            turnScope: AGENT_JOURNAL_THREAD_SCOPE
          }
        )
    const goal = (status: 'active' | 'complete') =>
      r.journal(TASK_CHAT).appendItem(
        { provider: 'orca', clientMessageId: `goal-${status}` },
        {
          kind: 'status',
          text: status,
          threadGoal: {
            state: 'set',
            goal: {
              objective: 'Tidy up',
              status,
              tokenBudget: null,
              tokensUsed: 0,
              timeUsedSeconds: 0,
              createdAt: 1,
              updatedAt: 1
            }
          }
        },
        {
          fence: r.store.requireWritableRecord(TASK_CHAT).lease.runtimeFence,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
    const outcomeOf = (id: string) => d.botRequestOutcomes.getBotRequestOutcome(id)
    const mailTo = (id: OrcaSessionId) =>
      d.inbox.getAllMessagesForHandle(formatOrcaSessionAddress(id)).map(({ subject }) => subject)
    return { ...rigged, handoff, startWorker, turn, goal, outcome: outcomeOf, mailTo }
  }

  it('leaves every chat that is still needed open, and says why', async () => {
    const { r, d, store, automations, tabPeople, close, place } = await setup()
    expect(await close([HOME])).toEqual(['It is a Home Chat.'])
    expect(await close([TASK_CHAT], TASK_CHAT)).toEqual(['It is the chat you are asking from.'])

    automations.push(makeAuto('auto', 'bot-2100', TASK_CHAT, false))
    expect(await close([TASK_CHAT])).toEqual(['An automation runs in it.'])
    automations.length = 0

    d.db
      .prepare('INSERT INTO open_bot_requests (from_handle, message_id) VALUES (?, ?)')
      .run(formatOrcaSessionAddress(TASK_CHAT), 'msg-open')
    expect(await close([TASK_CHAT])).toEqual([
      'It has running workers, unread mail or an unanswered request.'
    ])
    d.db.prepare("DELETE FROM open_bot_requests WHERE message_id = 'msg-open'").run()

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

  it('closes a chat whose handoff was read and never answered, once nobody works on it or waits', async () => {
    const { r, d, close, handoff, startWorker, turn, goal, outcome, mailTo } = await handingOver()
    const kept = [OWING]
    const asked = handoff('asked', HOME, SENDER)
    const passedOn = handoff('passed-on', SENDER, TASK_CHAT, { answersRequest: asked })
    const finishWorker = startWorker()
    await turn('turn-1', 'running')
    expect(await close([SENDER])).toEqual(kept)
    await turn('turn-1', 'completed')
    finishWorker()
    // Whoever asked first still waits.
    expect(await close([SENDER])).toEqual(kept)

    d.botRequestOutcomes.recordBotAnswer(asked)
    const finishAnother = startWorker()
    expect(await close([SENDER])).toEqual(kept)
    finishAnother()
    await turn('turn-2', 'running')
    expect(await close([SENDER])).toEqual(kept)
    const idle = () =>
      eventually(() => expect(r.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle'))
    // A failed turn's own path still has to tell the sender why.
    await turn('turn-2', 'completed', 'failure')
    await idle()
    expect(await close([SENDER])).toEqual(kept)
    await turn('turn-3', 'completed')
    await idle()
    const holds = vi.spyOn(r.host.deps.recoveryCapsule!, 'holds')
    holds.mockImplementation(async (id) => id === TASK_CHAT)
    expect(await close([SENDER])).toEqual(kept)
    holds.mockRestore()
    const subagents = vi.spyOn(r.host, 'hasChildWorkOpen')
    subagents.mockImplementation((id) => id === TASK_CHAT)
    expect(await close([SENDER])).toEqual(kept)
    subagents.mockRestore()
    // A usage-limit pause that began after its saved chat was read.
    const readSummary = r.host.readStatusSummary.bind(r.host)
    const paused = vi.spyOn(r.host, 'readStatusSummary').mockImplementation((id) => {
      const summary = readSummary(id)
      return summary && id === TASK_CHAT
        ? {
            ...summary,
            usageLimitContinue: { turnItemId: 'turn-3', state: 'scheduled', resetsAt: 1 }
          }
        : summary
    })
    expect(await close([SENDER])).toEqual(kept)
    paused.mockRestore()
    // Between two turns of a goal.
    await goal('active')
    expect(await close([SENDER])).toEqual(kept)
    await goal('complete')
    expect(outcome(passedOn)).toBeNull()

    expect(await close([SENDER])).toEqual(['closed'])
    expect(mailTo(SENDER)).toEqual(['asked'])
    // A late answer still counts.
    expect(d.botRequestOutcomes.recordBotAnswer(passedOn)).toEqual({ posted: false })
  })

  it('ends a handoff passed on twice only once the first asker has its answer', async () => {
    const { r, d, close, handoff, turn, outcome } = await handingOver()
    expect(await attachChat(r.host, MATE_CHAT, 'thread-last')).toMatchObject({ ok: true })
    const asked = handoff('asked', HOME, SENDER)
    const first = handoff('first', SENDER, TASK_CHAT, { answersRequest: asked })
    const second = handoff('second', TASK_CHAT, MATE_CHAT, { answersRequest: first })
    await turn('turn-1', 'completed')
    await turn('turn-2', 'completed', 'success', MATE_CHAT)
    expect(await close([SENDER])).toEqual([OWING])
    expect([first, second].map(outcome)).toEqual([null, null])

    d.botRequestOutcomes.recordBotAnswer(asked)
    expect(await close([SENDER])).toEqual(['closed'])
    expect([first, second].map(outcome)).toEqual(['unanswered', 'unanswered'])
  })

  it('tells a chat linked to a chat app, once, that its handoff got no answer', async () => {
    const { linked, close, handoff, turn, outcome, mailTo } = await handingOver()
    linked.add(SENDER)
    const passedOn = handoff('passed-on', SENDER, TASK_CHAT, { askedInConversation: SENDER })
    await turn('turn-1', 'completed')
    expect(await close([SENDER])).toEqual([OWING])
    expect(outcome(passedOn)).toBe('unanswered')
    expect(await close([SENDER])).toEqual([OWING])
    expect(mailTo(SENDER)).toEqual(['Re: passed-on'])
  })

  it('keeps a handoff open while the chat it went to sleeps on a question to its person', async () => {
    const { r, close, handoff, turn, outcome } = await handingOver()
    const passedOn = handoff('passed-on', SENDER, TASK_CHAT)
    await turn('turn-1', 'completed')
    const say = (clientMessageId: string, body: AgentJournalItemBody) =>
      r.journal().appendItem({ provider: 'orca', clientMessageId }, body, {
        fence: r.store.requireWritableRecord(TASK_CHAT).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      })
    await say('ask', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: CODEX_ASYNC_QUESTION_TOOL,
          callId: 'call-1',
          input: { questions: [{ title: 'Which shape?', options: ['Star', 'Circle'] }] }
        }
      ]
    })
    await r.quitRestartHostProcess()
    setStructuredAgentSessionHost(r.host)
    expect(r.host.readStatusSummary(TASK_CHAT)?.awaitsAnswer).toBeFalsy()
    expect(await close([SENDER])).toEqual([OWING])
    expect(outcome(passedOn)).toBeNull()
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
    await expect(close([TASK_CHAT], OTHER_HOME, 'mate-terminal')).rejects.toThrow(
      "Only the owner's own bots"
    )
    expect(place(TASK_CHAT)).toBe('tab')
    expect(await close([TASK_CHAT], OTHER_HOME)).toEqual(['closed'])
  })
})
