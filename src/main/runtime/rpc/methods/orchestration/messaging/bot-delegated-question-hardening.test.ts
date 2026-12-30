import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_LIMITS } from '#shared/bots/items/bot-items'
import { BotItemWorkerLinks } from '../../../../../bots/items/bot-item-worker-links'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import { sessionMailTaker } from '../../../../orchestration/db/messages/mail-taker'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { cleanupDeletedBotOrchestration } from '../../bots/roster/delete-cleanup'
import {
  advanceDelegatedQuestionsForDeletedBot,
  handleDelegatedQuestionHopUnresolved,
  recoverStrandedDelegatedQuestions
} from './bot-delegated-question-lifecycle'
import { settleBotRequestFailure } from './bot-request-outcome'
import type * as RecipientRouting from './recipient-routing'
import {
  ALPHA_HOME,
  ALPHA_HOME_CLEARED,
  BRAVO_HOME,
  BRAVO_HOME_CLEARED,
  BRAVO_NEW_CHAT,
  CHARLIE_HOME,
  DELTA_HOME,
  createDelegatedQuestionHarness,
  journalMailWake,
  wrapBotItemsRemote
} from './bot-delegated-question.test-fixture'

const state = vi.hoisted(() => {
  const alphaHome = '00000000-0000-4000-8000-000000001001'
  const bravoHome = '00000000-0000-4000-8000-000000001002'
  const bravoSibling = '00000000-0000-4000-8000-000000001003'
  const bravoNewChat = '00000000-0000-4000-8000-000000001004'
  const charlieHome = '00000000-0000-4000-8000-000000001005'
  const deltaHome = '00000000-0000-4000-8000-000000001007'
  const bravoHomeCleared = '00000000-0000-4000-8000-000000001008'
  const alphaHomeCleared = '00000000-0000-4000-8000-000000001009'
  const journals: Record<string, AgentJournalRenderItem[]> = {}
  const sessionsOf: Record<string, string[]> = {
    alpha: [alphaHome, alphaHomeCleared],
    bravo: [bravoHome, bravoSibling, bravoNewChat, bravoHomeCleared],
    charlie: [charlieHome],
    delta: [deltaHome]
  }
  return {
    journals,
    closedChats: new Set<string>(),
    queueCards: new Map<string, { state: string; consumedAs: string | null }>(),
    refusedSendCardless: new Set<string>(),
    clearedSuccessors: new Map<string, string>(),
    clearedRoots: new Map<string, string>(),
    sessionsOf,
    bravoNewChat,
    alphaHome
  }
})

vi.mock('../../../../../bots/chats/bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async (sessionId: string) => {
      const items = state.journals[sessionId] ?? []
      return {
        operationWindow: async () => ({ complete: true, snapshot: { items, submissions: [] } }),
        turnAttribution: async (turnId: string) => ({
          messages: items.filter((item) => item.itemId === turnId)
        }),
        promptItem: async () => null
      }
    },
    conversation: async (sessionId: string) => {
      const items = state.journals[sessionId] ?? []
      return {
        journal: {
          reads: {
            operationWindow: async () => ({ complete: true, snapshot: { items, submissions: [] } }),
            turnAttribution: async (turnId: string) => ({
              messages: items.filter((item) => item.itemId === turnId)
            })
          },
          readInOrder: async <T>(
            fn: (reads: {
              queue: (q: { messageId: string }) => Promise<{
                kind: 'get'
                card: { state: string; consumedAs: string | null } | null
              }>
            }) => Promise<T>
          ) =>
            fn({
              queue: async ({ messageId }) => ({
                kind: 'get',
                card: state.queueCards.get(messageId) ?? null
              })
            })
        }
      }
    },
    mutations: { setUserConversationName: vi.fn(async () => undefined) }
  }),
  runtimeBotChats: () => ({
    ensure: vi.fn(async (botId: string) => state.sessionsOf[botId]?.[0] ?? state.alphaHome),
    withChat: vi.fn(
      async (botId: string, _of: unknown, work: (sessionId: string) => Promise<unknown>) =>
        work(state.sessionsOf[botId]?.[0] ?? state.alphaHome)
    )
  }),
  startBotSession: async (
    runtime: {
      parts: {
        orchestration: {
          getOrchestrationDb: () => {
            botConversationActsFor: {
              recordBotConversationActsFor: (id: string, record: unknown) => void
            }
          }
        }
      }
    },
    bot: { id: string },
    input?: { actsFor?: unknown }
  ) => {
    const sessionId =
      bot.id === 'bravo'
        ? state.bravoNewChat
        : (state.sessionsOf[bot.id]?.[0] ?? state.bravoNewChat)
    if (input?.actsFor) {
      runtime.parts.orchestration
        .getOrchestrationDb()
        .botConversationActsFor.recordBotConversationActsFor(sessionId, input.actsFor)
    }
    return sessionId
  },
  closeBotSession: vi.fn(async () => ({ stopped: true }))
}))
vi.mock('../../bots/chats/chat-reach', () => {
  // Mirrors real `chat-reach.ts`: only canonical chat roots satisfy `root(live) === chatId`,
  // returning the live `/clear` successor session ID when one is active.
  const taking = (bot: { id: string }, chatId: string) =>
    !state.closedChats.has(chatId) &&
    !state.clearedRoots.has(chatId) &&
    state.sessionsOf[bot.id]?.includes(chatId)
      ? { title: null, sessionId: state.clearedSuccessors.get(chatId) ?? chatId }
      : null
  const reach = (bot: { id: string }, chatId: string) => {
    if (state.closedChats.has(chatId)) {
      return { kind: 'closed' as const }
    }
    const found = taking(bot, chatId)
    return found ? { kind: 'reachable' as const, ...found } : { kind: 'unavailable' as const }
  }
  return {
    botChatTakingMail: async (_runtime: unknown, bot: { id: string }, chatId: string) =>
      taking(bot, chatId),
    botChatTakingMailNow: (_runtime: unknown, bot: { id: string }, chatId: string) =>
      taking(bot, chatId),
    botChatMailReach: async (_runtime: unknown, bot: { id: string }, chatId: string) =>
      reach(bot, chatId),
    botChatMailReachNow: (_runtime: unknown, bot: { id: string }, chatId: string) =>
      reach(bot, chatId)
  }
})
vi.mock('./recipient-routing', async (importOriginal) => {
  const actual = await importOriginal<typeof RecipientRouting>()
  return {
    ...actual,
    resolveBareOrchestrationRecipient: (
      params: Parameters<typeof actual.resolveBareOrchestrationRecipient>[0]
    ) =>
      params.handle.startsWith('orca_session_id:')
        ? { ok: true as const, to: params.handle, runId: params.senderRunId }
        : actual.resolveBareOrchestrationRecipient(params),
    resolveReplyRecipient: (params: Parameters<typeof actual.resolveReplyRecipient>[0]) =>
      params.originalFrom.startsWith('orca_session_id:')
        ? { to: params.originalFrom, runId: params.originalRunId }
        : actual.resolveReplyRecipient(params)
  }
})
vi.mock('../../../../../bots/chats/bot-held-chat-request', () => ({
  failureHeldChat: async () => null,
  heldChatSentNext: () => 'sent'
}))
vi.mock('../../../../../bots/chats/bot-chat-status-line', () => ({
  noteInChat: () => undefined,
  writeInChat: () => undefined
}))
vi.mock('../../../../../bots/items/bot-item-chat-notes', () => ({
  noteBotItemWrite: async (
    store: { events: (uid: string, afterId: number, limit: number) => Promise<unknown[]> },
    _sessionId: string,
    record: { uid: string },
    eventId: number
  ) => store.events(record.uid, eventId - 1, 8),
  appendBotItemNote: async () => true,
  botItemNote: () => null
}))
vi.mock('../../../../../bots/items/bot-item-attachment-claims', () => ({
  claimSelfTakenItemUploads: async () => undefined,
  claimShownCommentUploads: async () => undefined,
  claimItemMailUploads: async () => undefined,
  claimTakenOverItemUploads: async () => undefined,
  itemCommentUploads: async () => []
}))
vi.mock('../../../../orchestration/workers/turn-stops/chat-request-error-read', () => ({
  readChatRequestFailure: async (failure: { id: string; sessionId: string }) => ({
    error: { text: 'Provider exited before turn started', kind: 'providerExited' },
    submission: {
      clientMessageId: failure.id,
      queuedMessageId: state.refusedSendCardless.has(failure.id) ? undefined : `card_${failure.id}`,
      dispatchState: 'rejected',
      handoverRecorded: true,
      answeredInTurn: false,
      rejection: { kind: 'providerExited', neverReachedAgent: true }
    }
  })
}))

type AddItemRes = { item: { uid: string; number: number; version: number } }
type SetItemRes = {
  item: { status: string; version: number }
  unchanged?: boolean
  delegatedQuestion?: { id: string; status: string; routedToBotName?: string; reused?: boolean }
}
type SendMsgRes = { message: { id: string } }

function parseJson<T>(raw: string): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test parses host-written JSON payloads/records.
  return JSON.parse(raw) as T
}

describe('delegated task question lifecycle, recovery, and chain hardening', () => {
  let h: ReturnType<typeof createDelegatedQuestionHarness>

  beforeEach(() => {
    h = createDelegatedQuestionHarness(state)
  })

  afterEach(() => {
    h?.dispose()
  })

  it('B5 & M8: cancels on all waiting-exit paths, prevents stale hijacking, handles plain owner comments & bare needs_you, and rejects misplaced --needs-human', async () => {
    const m8Item = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'M8 check', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await expect(
      h.callItem(
        'bots.items.set',
        { item: String(m8Item.item.number), status: 'working', needsHuman: true },
        h.botCtx(BRAVO_HOME)
      )
    ).rejects.toThrow(/--needs-human goes with --status needs-you/i)

    const makeRouted = async (title: string) => {
      const added = await h.callItem<AddItemRes>(
        'bots.items.add',
        { title, forBot: 'bot:Bravo' },
        h.botCtx(ALPHA_HOME)
      )
      const routed = await h.callItem<SetItemRes>(
        'bots.items.set',
        { item: String(added.item.number), status: 'needs_you', comment: 'Need input' },
        h.botCtx(BRAVO_HOME)
      )
      const dqId = routed.delegatedQuestion!.id
      const msgId = h.db.delegatedQuestions.get(dqId)!.current_message_id!
      return { added, dqId, msgId }
    }

    // (a) `bots.items.set --status working`
    const a = await makeRouted('Exit via set')
    await h.callItem(
      'bots.items.set',
      { item: String(a.added.item.number), status: 'working' },
      h.botCtx(BRAVO_HOME)
    )
    expect(h.db.delegatedQuestions.get(a.dqId)!.status).toBe('canceled')
    await handleDelegatedQuestionHopUnresolved(h.runtime, a.dqId, a.msgId, 'ended')
    expect(h.itemsStore.get(a.added.item.uid)!.status).toBe('working')

    // (b) `bots.items.link` with `dispatch:<id>`
    const b = await makeRouted('Exit via link')
    await h.callItem(
      'bots.items.link',
      { item: String(b.added.item.number), refs: ['dispatch:ctx_link_1'] },
      h.botCtx(BRAVO_HOME)
    )
    expect(h.itemsStore.get(b.added.item.uid)!.status).toBe('working')
    expect(h.db.delegatedQuestions.get(b.dqId)!.status).toBe('canceled')

    // (c) `BotItemWorkerLinks` / `linkStartedWorker`
    const c = await makeRouted('Exit via linkStartedWorker')
    const run = h.db.runs.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BRAVO_HOME
    })
    const task = h.db.tasks.createTask({ spec: 'work', runId: run.id })
    const dispatch = createRootDispatch(h.db, task.id, 'term_lw')
    h.db.db
      .prepare('UPDATE dispatch_contexts SET origin_ref = ? WHERE id = ?')
      .run(`bot-item:${c.added.item.uid}`, dispatch.id)
    const remote = wrapBotItemsRemote(h.itemsStore)
    const workerLinks = new BotItemWorkerLinks({
      store: () => ({ remote, linkedDispatches: async () => new Set() }),
      db: () => h.db,
      starter: () => ({ sessionId: BRAVO_HOME, chatId: BRAVO_HOME }),
      starterBotId: () => 'bravo',
      linksOf: async () => [],
      sendOwedMail: async () => undefined,
      changed: async () => undefined,
      warn: () => undefined
    })
    workerLinks.dispatchChanged(dispatch.id)
    await h.quiesce()
    expect(h.itemsStore.get(c.added.item.uid)!.status).toBe('working')
    expect(h.db.delegatedQuestions.get(c.dqId)!.status).toBe('canceled')

    // (d) bot-initiated `bots.items.reassign`
    const d = await makeRouted('Exit via bot reassign')
    await h.callItem(
      'bots.items.reassign',
      { item: String(d.added.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    expect(h.db.delegatedQuestions.get(d.dqId)!.status).toBe('canceled')

    // (e) `bots.items.owner.status` to `working`
    const e = await makeRouted('Exit via owner status')
    await h.callItem(
      'bots.items.owner.status',
      { items: [String(e.added.item.number)], status: 'working' },
      h.ownerCtx()
    )
    expect(h.db.delegatedQuestions.get(e.dqId)!.status).toBe('canceled')

    // `owner.comment` with `plain: true` marks comment-only escalated Needs you answered_by_owner,
    // while keeping ask-holding Needs you open!
    const commentOnly = await makeRouted('Comment-only Needs you')
    await h.callOrch(
      'orchestration.reply',
      { id: commentOnly.msgId, action: 'escalate' },
      ALPHA_HOME
    )
    await h.callItem(
      'bots.items.owner.comment',
      { item: String(commentOnly.added.item.number), text: 'Go ahead', plain: true },
      h.ownerCtx()
    )
    expect(h.db.delegatedQuestions.get(commentOnly.dqId)!.status).toBe('answered_by_owner')

    const askItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Ask-holding Needs you', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const askEsc = await h.callItem<SetItemRes>(
      'bots.items.set',
      {
        item: String(askItem.item.number),
        status: 'needs_you',
        needsHuman: true,
        ask: { questions: [{ prompt: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }] }
      },
      h.botCtx(BRAVO_HOME)
    )
    await h.callItem(
      'bots.items.owner.comment',
      { item: String(askItem.item.number), text: 'Side note', plain: true },
      h.ownerCtx()
    )
    expect(h.itemsStore.get(askItem.item.uid)!.status).toBe('needs_you')
    expect(h.db.delegatedQuestions.get(askEsc.delegatedQuestion!.id)!.status).toBe(
      'escalated_needs_you'
    )

    // Bare `item.status === 'needs_you'` (owner set needs_you with questionEvent === null):
    // bot follow-up `--status needs-you` does not crash or stamp `needs_human`.
    const bareItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Bare owner Needs you', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.owner.status',
      { items: [String(bareItem.item.number)], status: 'needs_you' },
      h.ownerCtx()
    )
    const bareFollowup = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(bareItem.item.number), status: 'needs_you', comment: 'Added context' },
      h.botCtx(BRAVO_HOME)
    )
    expect(bareFollowup.item.status).toBe('needs_you')
    expect(h.db.delegatedQuestions.listOpenByOriginItem(bareItem.item.uid)).toEqual([])
  })

  it('M2, M3, M4, M6 & Minor #1: handles usage-limit race, startup recovery, cardless refused-send, no M3 sideways jump, M4 delete order, M6 closed chats, and 4-hop peek', async () => {
    // M2a: Real `failed-continues` ordering WITHOUT pre-seeding `noteBotQuestionFailure`.
    const ulItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Usage limit race', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const ulRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(ulItem.item.number), status: 'needs_you', comment: 'Need approval' },
      h.botCtx(BRAVO_HOME)
    )
    const ulDqId = ulRouted.delegatedQuestion!.id
    const ulMsg = h.db.delegatedQuestions.get(ulDqId)!.current_message_id!
    h.setRunning(ALPHA_HOME, true)
    h.db.inbox.markAsRead([ulMsg], sessionMailTaker(ALPHA_HOME))
    h.usageLimitContinue.set(ALPHA_HOME, { state: 'scheduled' })
    h.failedTurns.set(ALPHA_HOME, 'turn-ul-race')
    h.setRunning(ALPHA_HOME, false)
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(ulDqId)!.status).toBe('routing')
    expect(h.itemsStore.get(ulItem.item.uid)!.status).toBe('waiting')

    h.usageLimitContinue.delete(ALPHA_HOME)
    h.reconciler.decideAll()
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(ulDqId)!.status).toBe('escalated_needs_you')

    // M2b: Startup recovery of stranded `routing` (NULL message_id) + unattached `escalated_needs_you`.
    const recItem1 = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Stranded unbound', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    h.itemsStore.set(
      recItem1.item.uid,
      { status: 'waiting', note: 'Waiting' },
      { kind: 'bot', botId: 'bravo', chatId: BRAVO_HOME }
    )
    const strandedUnbound = h.db.delegatedQuestions.createOrReuse({
      originItemUid: recItem1.item.uid,
      originItemNumber: recItem1.item.number,
      originBotId: 'bravo',
      originChatId: BRAVO_HOME,
      originHandoffId: null,
      dedupeKey: 'stranded-unbound',
      goal: 'Goal',
      blocker: 'Blocker',
      status: 'routing',
      currentBotId: 'alpha',
      currentChatId: ALPHA_HOME,
      currentHandoffId: null,
      currentMessageId: null,
      visitedBots: ['bravo', 'alpha'],
      visitedHandoffs: [],
      hopCount: 1
    }).row
    const recItem2 = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Stranded unattached escalation', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    h.itemsStore.set(
      recItem2.item.uid,
      { status: 'waiting', note: 'Waiting' },
      { kind: 'bot', botId: 'bravo', chatId: BRAVO_HOME }
    )
    const strandedEsc = h.db.delegatedQuestions.createOrReuse({
      originItemUid: recItem2.item.uid,
      originItemNumber: recItem2.item.number,
      originBotId: 'bravo',
      originChatId: BRAVO_HOME,
      originHandoffId: null,
      dedupeKey: 'stranded-esc',
      goal: 'Goal',
      blocker: 'Interrupted write',
      status: 'escalated_needs_you',
      visitedBots: ['bravo'],
      visitedHandoffs: [],
      hopCount: 1,
      escalationReason: 'unanswered'
    }).row
    await recoverStrandedDelegatedQuestions(h.runtime, h.db)
    expect(h.db.delegatedQuestions.get(strandedUnbound.id)!.status).toBe('escalated_needs_you')
    expect(h.itemsStore.get(recItem1.item.uid)!.status).toBe('needs_you')
    expect(h.db.delegatedQuestions.get(strandedEsc.id)!.needs_you_event_id).not.toBeNull()
    expect(h.itemsStore.get(recItem2.item.uid)!.status).toBe('needs_you')

    // M2c: Cardless `refused-send` (`queuedMessageId === undefined`) escalates delegated hop cleanly.
    const cardlessItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Cardless refusal', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const cardlessRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(cardlessItem.item.number), status: 'needs_you', comment: 'Need token' },
      h.botCtx(BRAVO_HOME)
    )
    const qCardless = h.db.delegatedQuestions.get(
      cardlessRouted.delegatedQuestion!.id
    )!.current_message_id!
    state.journals[ALPHA_HOME] = [
      journalMailWake('turn-cardless', qCardless, `orca_session_id:${BRAVO_HOME}`)
    ]
    state.refusedSendCardless.add('turn-cardless')
    await settleBotRequestFailure(h.runtime, {
      kind: 'refused-send',
      id: 'turn-cardless',
      sessionId: ALPHA_HOME,
      agent: 'codex',
      outcome: 'failure',
      read: async () => null
    })
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(cardlessRouted.delegatedQuestion!.id)!.status).toBe(
      'escalated_needs_you'
    )
    expect(h.itemsStore.get(cardlessItem.item.uid)!.status).toBe('needs_you')

    // M3: Recipient-owned `currentRecord.item` must NOT jump sideways to an unrelated delegator (Delta).
    const bravoOwnedFromDelta = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Delta item on Bravo', forBot: 'bot:Bravo' },
      h.botCtx(DELTA_HOME)
    )
    const alphaHandoffWithItem = await h.callOrch<SendMsgRes>(
      'orchestration.send',
      {
        to: 'bot:Bravo',
        type: 'handoff',
        subject: 'Alpha work citing Bravo item',
        body: 'Do work',
        item: String(bravoOwnedFromDelta.item.number)
      },
      ALPHA_HOME
    )
    state.journals[BRAVO_HOME] = [
      journalMailWake('turn-b-m3', alphaHandoffWithItem.message.id, `orca_session_id:${ALPHA_HOME}`)
    ]
    const m3Child = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Charlie work from Bravo', forBot: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    const m3Routed = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(m3Child.item.number), status: 'needs_you', comment: 'Need spec' },
      h.botCtx(CHARLIE_HOME)
    )
    const qM3 = h.db.delegatedQuestions.get(m3Routed.delegatedQuestion!.id)!.current_message_id!
    await h.callOrch('orchestration.reply', { id: qM3, action: 'forward' }, BRAVO_HOME)
    expect(h.db.delegatedQuestions.get(m3Routed.delegatedQuestion!.id)!.current_bot_id).toBe(
      'alpha'
    )
    const qM3Alpha = h.db.delegatedQuestions.get(
      m3Routed.delegatedQuestion!.id
    )!.current_message_id!
    await h.callOrch('orchestration.reply', { id: qM3Alpha, action: 'forward' }, ALPHA_HOME)
    expect(h.db.delegatedQuestions.get(m3Routed.delegatedQuestion!.id)!.status).toBe(
      'escalated_needs_you'
    )

    // M6: When BOTH preferred chat and Home Chat of Bravo are closed, Bravo is unreachable -> skips to Alpha.
    const m6Item = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Both chats closed', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(m6Item.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    state.closedChats.add(BRAVO_HOME)
    state.closedChats.add(BRAVO_NEW_CHAT)
    const m6Routed = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(m6Item.item.number), status: 'needs_you', comment: 'Bravo unreachable' },
      h.botCtx(CHARLIE_HOME)
    )
    expect(m6Routed.delegatedQuestion).toMatchObject({
      status: 'routing',
      routedToBotName: 'Alpha'
    })
    state.closedChats.delete(BRAVO_HOME)
    state.closedChats.delete(BRAVO_NEW_CHAT)

    // Minor #1: 4-hop chain `Alpha -> Bravo (paused) -> Charlie -> Delta` reports `canForwardUp: true, upstreamBotName: 'Alpha'` to Charlie!
    const fourHop = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: '4-hop peek', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(fourHop.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(fourHop.item.number), to: 'bot:Delta' },
      h.botCtx(CHARLIE_HOME)
    )
    h.bots.find((b) => b.id === 'bravo')!.paused = true
    const fourRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(fourHop.item.number), status: 'needs_you', comment: 'Need direction' },
      h.botCtx(DELTA_HOME)
    )
    const qFour = h.db.delegatedQuestions.get(fourRouted.delegatedQuestion!.id)!.current_message_id!
    const qFourRec = parseJson<BotRequestRecord>(h.db.botRequests.getBotRequest(qFour)!.record)
    expect(qFourRec.delegatedQuestion?.canForwardUp).toBe(true)
    expect(qFourRec.delegatedQuestion?.upstreamBotName).toBe('Alpha')
    h.bots.find((b) => b.id === 'bravo')!.paused = false

    // M4: Deleting intermediate delegator Bravo advances routing question to Alpha BEFORE pruning Bravo's rows!
    const m4Handoff = await h.callOrch<SendMsgRes>(
      'orchestration.send',
      { to: 'bot:Bravo', chat: 'new', type: 'handoff', subject: 'M4 chain', body: 'Delegate down' },
      ALPHA_HOME
    )
    state.journals[BRAVO_NEW_CHAT] = [
      journalMailWake('turn-b-m4', m4Handoff.message.id, `orca_session_id:${ALPHA_HOME}`)
    ]
    const m4Item = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'M4 deleted middle bot', forBot: 'bot:Charlie' },
      h.botCtx(BRAVO_NEW_CHAT)
    )
    const m4Routed = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(m4Item.item.number), status: 'needs_you', comment: 'Need help' },
      h.botCtx(CHARLIE_HOME)
    )
    expect(m4Routed.delegatedQuestion?.routedToBotName).toBe('Bravo')
    h.deletedBots.add('bravo')
    await advanceDelegatedQuestionsForDeletedBot(h.runtime, 'bravo')
    await cleanupDeletedBotOrchestration(h.runtime, 'bravo', [BRAVO_HOME, BRAVO_NEW_CHAT])
    expect(h.db.delegatedQuestions.get(m4Routed.delegatedQuestion!.id)!.current_bot_id).toBe(
      'alpha'
    )
  })

  it('NB1, NM1 & N1: bounds >8000-char bot answers without suppressing wake, survives post-commit item errors, resolves /clear successors, and reattaches already-written stranded Needs you', async () => {
    // NB1a: >8,000-char multi-line delegator answer delivers full replyMessage, clips item comment
    // preserving line breaks, moves item to working, and wakes waiting bot.
    const longAnsItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Long answer task', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const longRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(longAnsItem.item.number), status: 'needs_you', comment: 'Need detailed plan' },
      h.botCtx(BRAVO_HOME)
    )
    const qLong = h.db.delegatedQuestions.get(longRouted.delegatedQuestion!.id)!.current_message_id!
    const notifySpy = vi.mocked(h.runtime.parts.mail.notifyMessageArrived)
    notifySpy.mockClear()
    const fullAnswer = `Step 1: verify staging\nStep 2: ${'detail '.repeat(1300)}end`
    expect(fullAnswer.length).toBeGreaterThan(BOT_ITEM_LIMITS.text)

    await h.callOrch('orchestration.reply', { id: qLong, body: fullAnswer }, ALPHA_HOME)
    const reply = h.db.inbox
      .getAllMessages(`orca_session_id:${BRAVO_HOME}`)
      .find((m) => m.reply_to === qLong)!
    expect(reply.body).toBe(fullAnswer)
    expect(h.itemsStore.get(longAnsItem.item.uid)!.status).toBe('working')
    const answerComment = h.itemsStore
      .events(longAnsItem.item.uid, 0, 20)
      .find(
        (ev) =>
          ev.kind === 'commented' &&
          ev.data.delegatedQuestionId === longRouted.delegatedQuestion!.id
      )!
    expect(String(answerComment.data.text).length).toBeLessThanOrEqual(BOT_ITEM_LIMITS.text)
    expect(String(answerComment.data.text)).toContain('Step 1: verify staging\nStep 2:')
    expect(notifySpy).toHaveBeenCalledWith(`orca_session_id:${BRAVO_HOME}`, reply.type)

    // NB1b: secondary bot-items.sqlite failure after orchestration commit still wakes waiting bot.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const errItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Secondary item write fail', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const errRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(errItem.item.number), status: 'needs_you', comment: 'Need port' },
      h.botCtx(BRAVO_HOME)
    )
    const qErr = h.db.delegatedQuestions.get(errRouted.delegatedQuestion!.id)!.current_message_id!
    const storeSpy = vi
      .spyOn(h.runtime.parts.bots.botItems.store(), 'recordDelegatedBotAnswer')
      .mockRejectedValueOnce(new Error('sqlite_busy'))
    notifySpy.mockClear()
    await h.callOrch('orchestration.reply', { id: qErr, body: 'Use 8080' }, ALPHA_HOME)
    storeSpy.mockRestore()
    warnSpy.mockRestore()
    expect(notifySpy).toHaveBeenCalledWith(`orca_session_id:${BRAVO_HOME}`, 'status')

    // NM1: `/clear`-ed Home Chat fallback resolves via rootOf(successor) in both routing and peek.
    const nm1Item = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Cleared Home Chat task', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(nm1Item.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_NEW_CHAT)
    )
    state.closedChats.add(BRAVO_NEW_CHAT)
    state.clearedSuccessors.set(BRAVO_HOME, BRAVO_HOME_CLEARED)
    state.clearedRoots.set(BRAVO_HOME_CLEARED, BRAVO_HOME)
    state.clearedSuccessors.set(ALPHA_HOME, ALPHA_HOME_CLEARED)
    state.clearedRoots.set(ALPHA_HOME_CLEARED, ALPHA_HOME)
    const bravo = h.bots.find((b) => b.id === 'bravo')!
    const alpha = h.bots.find((b) => b.id === 'alpha')!
    const prevBravoChat = bravo.chatSessionId
    const prevAlphaChat = alpha.chatSessionId
    bravo.chatSessionId = null
    alpha.chatSessionId = ALPHA_HOME_CLEARED
    const nm1Routed = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(nm1Item.item.number), status: 'needs_you', comment: 'Reach cleared Home' },
      h.botCtx(CHARLIE_HOME)
    )
    bravo.chatSessionId = prevBravoChat
    alpha.chatSessionId = prevAlphaChat
    expect(nm1Routed.delegatedQuestion).toMatchObject({
      status: 'routing',
      routedToBotName: 'Bravo'
    })
    const qNm1 = h.db.delegatedQuestions.get(nm1Routed.delegatedQuestion!.id)!.current_message_id!
    expect(h.db.inbox.getMessageById(qNm1)!.to_handle).toBe(`orca_session_id:${BRAVO_HOME_CLEARED}`)
    const qNm1Rec = parseJson<BotRequestRecord>(h.db.botRequests.getBotRequest(qNm1)!.record)
    expect(qNm1Rec.delegatedQuestion?.canForwardUp).toBe(true)
    expect(qNm1Rec.delegatedQuestion?.upstreamBotName).toBe('Alpha')

    // N1: `completeStrandedEscalatedNeedsYou` reattaches `questionEvent` when item already moved to `needs_you`.
    const n1Item = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Crash after needs_you write', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    h.itemsStore.set(
      n1Item.item.uid,
      { status: 'needs_you', comment: 'Written before crash' },
      { kind: 'bot', botId: 'bravo', chatId: BRAVO_HOME }
    )
    const writtenEvent = h.itemsStore.get(n1Item.item.uid)!.questionEvent!
    const n1Dq = h.db.delegatedQuestions.createOrReuse({
      originItemUid: n1Item.item.uid,
      originItemNumber: n1Item.item.number,
      originBotId: 'bravo',
      originChatId: BRAVO_HOME,
      originHandoffId: null,
      dedupeKey: 'n1-already-written',
      goal: 'Goal',
      blocker: 'Blocker',
      status: 'escalated_needs_you',
      visitedBots: ['bravo'],
      visitedHandoffs: [],
      hopCount: 1,
      escalationReason: 'unanswered'
    }).row
    await recoverStrandedDelegatedQuestions(h.runtime, h.db)
    const recovered = h.db.delegatedQuestions.get(n1Dq.id)!
    expect(recovered.status).toBe('escalated_needs_you')
    expect(recovered.needs_you_event_id).toBe(writtenEvent)
  })
})
