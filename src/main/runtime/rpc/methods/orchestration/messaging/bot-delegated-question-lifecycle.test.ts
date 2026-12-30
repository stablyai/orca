import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { sessionMailTaker } from '../../../../orchestration/db/messages/mail-taker'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import { noteBotQuestionFailure } from './bot-question-notices'
import { dropUnreadBotRequests, settleBotRequestFailure } from './bot-request-outcome'
import { cancelDelegatedQuestionsForOriginBot } from './bot-delegated-question-lifecycle'
import type * as RecipientRouting from './recipient-routing'
import {
  ALPHA_HOME,
  BRAVO_HOME,
  BRAVO_NEW_CHAT,
  CHARLIE_HOME,
  createDelegatedQuestionHarness,
  journalMailWake,
  WORKER_SESSION
} from './bot-delegated-question.test-fixture'

const state = vi.hoisted(() => {
  const alphaHome = '00000000-0000-4000-8000-000000001001'
  const bravoHome = '00000000-0000-4000-8000-000000001002'
  const bravoSibling = '00000000-0000-4000-8000-000000001003'
  const bravoNewChat = '00000000-0000-4000-8000-000000001004'
  const charlieHome = '00000000-0000-4000-8000-000000001005'
  const journals: Record<string, AgentJournalRenderItem[]> = {}
  const sessionsOf: Record<string, string[]> = {
    alpha: [alphaHome],
    bravo: [bravoHome, bravoSibling, bravoNewChat],
    charlie: [charlieHome]
  }
  return {
    journals,
    closedChats: new Set<string>(),
    queueCards: new Map<string, { state: string; consumedAs: string | null }>(),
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
vi.mock('../../bots/chats/chat-reach', () => ({
  botChatTakingMail: async (_runtime: unknown, bot: { id: string }, chatId: string) =>
    !state.closedChats.has(chatId) && state.sessionsOf[bot.id]?.includes(chatId)
      ? { title: null, sessionId: chatId }
      : null,
  botChatTakingMailNow: (_runtime: unknown, bot: { id: string }, chatId: string) =>
    !state.closedChats.has(chatId) && state.sessionsOf[bot.id]?.includes(chatId)
      ? { title: null, sessionId: chatId }
      : null,
  botChatMailReach: async (_runtime: unknown, bot: { id: string }, chatId: string) =>
    state.closedChats.has(chatId)
      ? { kind: 'closed' as const }
      : state.sessionsOf[bot.id]?.includes(chatId)
        ? { kind: 'reachable' as const, title: null, sessionId: chatId }
        : { kind: 'unavailable' as const },
  botChatMailReachNow: (_runtime: unknown, bot: { id: string }, chatId: string) =>
    state.closedChats.has(chatId)
      ? { kind: 'closed' as const }
      : state.sessionsOf[bot.id]?.includes(chatId)
        ? { kind: 'reachable' as const, title: null, sessionId: chatId }
        : { kind: 'unavailable' as const }
}))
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
    error: { text: 'Stuck Retry card', kind: 'providerExited' },
    submission: {
      clientMessageId: failure.id,
      queuedMessageId: `card_${failure.id}`,
      dispatchState: 'rejected',
      handoverRecorded: true,
      answeredInTurn: false,
      rejection: { kind: 'providerExited', neverReachedAgent: true }
    }
  })
}))

type AddItemRes = { item: { uid: string; number: number } }
type SetItemRes = {
  item: { status: string }
  unchanged?: boolean
  delegatedQuestion?: { id: string; status: string; routedToBotName?: string; reused?: boolean }
}
type SendMsgRes = { message: { id: string } }

const ASK_SAMPLE = {
  context: 'CI is red on staging only.',
  questions: [
    {
      prompt: 'Which rollout strategy should we use?',
      options: [{ label: 'Canary 10%', detail: 'Safer rollback' }, { label: 'Full deploy' }],
      recommended: 0
    }
  ]
}

describe('delegated task question lifecycle & fallback edge cases', () => {
  let h: ReturnType<typeof createDelegatedQuestionHarness>

  beforeEach(() => {
    h = createDelegatedQuestionHarness(state)
  })

  afterEach(() => {
    h?.dispose()
  })

  it('Edge Cases 5 & 6: skips paused/deleted intermediate delegators, falls back when chat is closed, and auto-advances on post-routing drop', async () => {
    const item1 = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Auto-skip paused Bravo', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(item1.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    h.bots.find((b) => b.id === 'bravo')!.paused = true
    const skipped = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(item1.item.number), status: 'needs_you', comment: 'Need port number' },
      h.botCtx(CHARLIE_HOME)
    )
    expect(skipped.delegatedQuestion).toMatchObject({ status: 'routing', routedToBotName: 'Alpha' })

    h.bots.find((b) => b.id === 'bravo')!.paused = false
    const handoffClosed = await h.callOrch<SendMsgRes>(
      'orchestration.send',
      { to: 'bot:Charlie', type: 'handoff', subject: 'Closed chat test', body: 'Do work' },
      BRAVO_NEW_CHAT
    )
    state.journals[CHARLIE_HOME] = [
      journalMailWake(
        'turn-c-closed',
        handoffClosed.message.id,
        `orca_session_id:${BRAVO_NEW_CHAT}`
      )
    ]
    const itemClosed = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Closed delegator chat' },
      h.botCtx(CHARLIE_HOME)
    )
    state.closedChats.add(BRAVO_NEW_CHAT)
    await h.callItem(
      'bots.items.set',
      { item: String(itemClosed.item.number), status: 'needs_you', comment: 'Where to push?' },
      h.botCtx(CHARLIE_HOME)
    )
    const bravoHomeMsgs = h.db.inbox.getAllMessages(`orca_session_id:${BRAVO_HOME}`)
    expect(
      bravoHomeMsgs.some((m) => m.type === 'question' && m.body.includes('Where to push?'))
    ).toBe(true)

    h.bots.find((b) => b.id === 'bravo')!.paused = true
    await dropUnreadBotRequests(h.runtime, 'bravo', 'paused')
    await h.quiesce()
    expect(h.itemsStore.get(itemClosed.item.uid)!.status).toBe('needs_you')

    h.bots.find((b) => b.id === 'bravo')!.paused = false
    const itemDelMid = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Deleted middle delegator', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(itemDelMid.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    h.deletedBots.add('bravo')
    const delMidRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(itemDelMid.item.number), status: 'needs_you', comment: 'Middle bot gone?' },
      h.botCtx(CHARLIE_HOME)
    )
    expect(delMidRouted.delegatedQuestion).toMatchObject({
      status: 'routing',
      routedToBotName: 'Alpha'
    })
  })

  it('Edge Case 7: reconciles unanswered/failed turns, holds for #86573 worker & failed-continues, and handles stuck Retry card', async () => {
    const item = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Worker-held question', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(item.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    const r = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(item.item.number), status: 'needs_you', ask: ASK_SAMPLE },
      h.botCtx(CHARLIE_HOME)
    )
    const dqId = r.delegatedQuestion!.id
    const q1 = h.db.delegatedQuestions.get(dqId)!.current_message_id!

    h.setRunning(BRAVO_HOME, true)
    const bravoUnreadIds = h.db.inbox
      .getAllMessages(`orca_session_id:${BRAVO_HOME}`)
      .filter((m) => !m.read)
      .map((m) => m.id)
    h.db.inbox.markAsRead(bravoUnreadIds, sessionMailTaker(BRAVO_HOME))
    const run = h.db.runs.createRun({
      objective: 'bravo-check',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BRAVO_HOME
    })
    const task = h.db.tasks.createTask({ spec: 'check docs', runId: run.id })
    const worker = createRootDispatch(h.db, task.id, 'term_w')
    h.db.db
      .prepare(
        'UPDATE dispatch_contexts SET for_message_id = ?, assignee_orca_session_id = ? WHERE id = ?'
      )
      .run(q1, WORKER_SESSION, worker.id)
    h.setRunning(WORKER_SESSION, true)

    h.setRunning(BRAVO_HOME, false)
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(dqId)!.current_bot_id).toBe('bravo')
    expect(h.itemsStore.get(item.item.uid)!.status).toBe('waiting')

    h.setRunning(WORKER_SESSION, false)
    h.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(worker.id)
    h.reconciler.decideAll()
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(dqId)!.current_bot_id).toBe('alpha')
    const q2 = h.db.delegatedQuestions.get(dqId)!.current_message_id!

    h.setRunning(ALPHA_HOME, true)
    h.db.inbox.markAsRead([q2], sessionMailTaker(ALPHA_HOME))
    h.failedTurns.set(ALPHA_HOME, 'turn-ul-1')
    noteBotQuestionFailure(ALPHA_HOME, { requestId: 'turn-ul-1', why: 'failed-continues' })
    h.setRunning(ALPHA_HOME, false)
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(dqId)!.status).toBe('routing')
    expect(h.itemsStore.get(item.item.uid)!.status).toBe('waiting')

    h.failedTurns.set(ALPHA_HOME, 'turn-ul-2')
    noteBotQuestionFailure(ALPHA_HOME, {
      requestId: 'turn-ul-2',
      why: 'failed',
      reason: 'API down'
    })
    h.reconciler.decideAll()
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(dqId)!.status).toBe('escalated_needs_you')
    expect(h.db.delegatedQuestions.get(dqId)!.escalation_reason).toBe('unanswered')
    expect(h.itemsStore.get(item.item.uid)!.status).toBe('needs_you')
    expect(h.notifications).toHaveLength(1)

    const retryItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Stuck retry task', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const rRetry = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(retryItem.item.number), status: 'needs_you', comment: 'Need key' },
      h.botCtx(BRAVO_HOME)
    )
    const qRetry = h.db.delegatedQuestions.get(rRetry.delegatedQuestion!.id)!.current_message_id!
    state.journals[ALPHA_HOME] = [
      journalMailWake('turn-stuck', qRetry, `orca_session_id:${BRAVO_HOME}`)
    ]
    state.queueCards.set('card_turn-stuck', { state: 'returned', consumedAs: 'turn-stuck' })
    await settleBotRequestFailure(h.runtime, {
      kind: 'refused-send',
      id: 'turn-stuck',
      sessionId: ALPHA_HOME,
      agent: 'codex',
      outcome: 'failure',
      read: async () => null
    })
    await h.quiesce()
    expect(h.db.delegatedQuestions.get(rRetry.delegatedQuestion!.id)!.status).toBe(
      'escalated_needs_you'
    )
    expect(h.itemsStore.get(retryItem.item.uid)!.status).toBe('needs_you')
  })

  it('Edge Cases 8, 11, 12, 13: dedup retries, intermediate Needs you refusal, --needs-human, close/delete cleanup, group & paired fallback', async () => {
    const item = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Dedup task', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const first = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(item.item.number), status: 'needs_you', comment: 'Which API?' },
      h.botCtx(BRAVO_HOME)
    )
    const retry = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(item.item.number), status: 'needs_you', comment: '  Which   API?  ' },
      h.botCtx(BRAVO_HOME)
    )
    expect(retry.unchanged).toBe(true)
    expect(retry.delegatedQuestion?.id).toBe(first.delegatedQuestion!.id)
    expect(retry.delegatedQuestion?.reused).toBe(true)

    const q1 = h.db.delegatedQuestions.get(first.delegatedQuestion!.id)!.current_message_id!
    const alphaOwnItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Alpha own item' },
      h.botCtx(ALPHA_HOME)
    )
    state.journals[ALPHA_HOME] = [
      journalMailWake('turn-a-hop', q1, `orca_session_id:${BRAVO_HOME}`)
    ]
    await expect(
      h.callItem(
        'bots.items.set',
        { item: String(alphaOwnItem.item.number), status: 'needs_you', comment: 'Duplicate ask' },
        h.botCtx(ALPHA_HOME)
      )
    ).rejects.toThrow(/Do not open a separate Needs you item/i)

    const plain = h.db.messages.insertMessage({
      from: `orca_session_id:${ALPHA_HOME}`,
      to: `orca_session_id:${BRAVO_HOME}`,
      subject: 'Hello',
      body: 'Plain message',
      type: 'status'
    })
    await expect(
      h.callOrch('orchestration.reply', { id: plain.id, action: 'forward' }, BRAVO_HOME)
    ).rejects.toThrow(/only be used when replying to a routed delegated task question/i)

    await h.callItem(
      'bots.items.done',
      { item: String(item.item.number), note: 'Resolved' },
      h.botCtx(BRAVO_HOME)
    )
    expect(h.db.delegatedQuestions.get(first.delegatedQuestion!.id)!.status).toBe('canceled')
    expect(h.db.botRequestOutcomes.getBotRequestOutcome(q1)).toBe('dropped')

    const cancelItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Canceled task', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const cancelRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(cancelItem.item.number), status: 'needs_you', comment: 'Still needed?' },
      h.botCtx(BRAVO_HOME)
    )
    await h.callItem(
      'bots.items.cancel',
      { item: String(cancelItem.item.number), reason: 'No longer needed' },
      h.botCtx(BRAVO_HOME)
    )
    expect(h.db.delegatedQuestions.get(cancelRouted.delegatedQuestion!.id)!.status).toBe('canceled')

    const delItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Origin bot deleted', forBot: 'bot:Charlie' },
      h.botCtx(ALPHA_HOME)
    )
    const delRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(delItem.item.number), status: 'needs_you', comment: 'Question' },
      h.botCtx(CHARLIE_HOME)
    )
    cancelDelegatedQuestionsForOriginBot(h.runtime, 'charlie')
    expect(h.db.delegatedQuestions.get(delRouted.delegatedQuestion!.id)!.status).toBe('canceled')

    const humanItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Delete prod bucket', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    const humanSet = await h.callItem<SetItemRes>(
      'bots.items.set',
      {
        item: String(humanItem.item.number),
        status: 'needs_you',
        needsHuman: true,
        ask: ASK_SAMPLE
      },
      h.botCtx(BRAVO_HOME)
    )
    expect(humanSet.item.status).toBe('needs_you')
    expect(humanSet.delegatedQuestion?.status).toBe('escalated_needs_you')
    expect(h.db.delegatedQuestions.get(humanSet.delegatedQuestion!.id)!.escalation_reason).toBe(
      'needs_human'
    )

    const groupHandoffId = 'msg_group_handoff'
    h.db.botRequests.admitBotRequest({
      rootKey: 'grp:1',
      fromBotId: 'alpha',
      toBotId: 'bravo',
      purpose: 'handoff',
      depth: 1,
      record: JSON.stringify({
        group: {
          id: 'grp_1',
          rootRequestId: 'r1',
          rootSequence: 1,
          sourceSessionId: ALPHA_HOME,
          targetSessionId: BRAVO_HOME
        },
        fromBotId: 'alpha',
        fromBotName: 'Alpha',
        toBotId: 'bravo',
        toBotName: 'Bravo',
        purpose: 'handoff',
        depth: 1,
        askers: [{ kind: 'owner' }],
        request: null,
        conversation: null
      } satisfies BotRequestRecord),
      message: {
        id: groupHandoffId,
        from: `orca_session_id:${ALPHA_HOME}`,
        to: `orca_session_id:${BRAVO_HOME}`,
        subject: 'Group handoff',
        body: 'In room',
        type: 'handoff'
      }
    })
    const groupItem = h.itemsStore.add(
      {
        ownerBotId: 'bravo',
        chatId: BRAVO_HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Group room item',
        status: 'working',
        links: [],
        delegation: { handoffRequestId: groupHandoffId, fromBotId: 'alpha', fromChatId: ALPHA_HOME }
      },
      { kind: 'bot', botId: 'bravo', chatId: BRAVO_HOME }
    )
    const groupSet = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: groupItem.uid, status: 'needs_you', comment: 'Room decision' },
      h.botCtx(BRAVO_HOME)
    )
    expect(groupSet.item.status).toBe('needs_you')
    expect(groupSet.delegatedQuestion).toBeUndefined()

    const pairedHandoffId = 'msg_paired_handoff'
    h.db.botRequests.admitBotRequest({
      rootKey: 'paired:1',
      fromBotId: null,
      toBotId: 'bravo',
      purpose: 'handoff',
      depth: 1,
      record: JSON.stringify({
        fromBotId: null,
        fromBotName: 'RemoteAlpha',
        fromPairedComputer: 'BuildMac',
        toBotId: 'bravo',
        toBotName: 'Bravo',
        purpose: 'handoff',
        depth: 1,
        askers: [{ kind: 'owner' }],
        request: null,
        conversation: null
      } satisfies BotRequestRecord),
      message: {
        id: pairedHandoffId,
        from: 'peer:buildmac',
        to: `orca_session_id:${BRAVO_HOME}`,
        subject: 'Remote job',
        body: 'From paired Mac',
        type: 'handoff'
      }
    })
    state.journals[BRAVO_HOME] = [
      journalMailWake('turn-b-paired', pairedHandoffId, 'peer:buildmac')
    ]
    const pairedChild = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Paired downstream task', forBot: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    const pairedRouted = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(pairedChild.item.number), status: 'needs_you', comment: 'Need remote input' },
      h.botCtx(CHARLIE_HOME)
    )
    expect(pairedRouted.delegatedQuestion?.routedToBotName).toBe('Bravo')
    const qPaired = h.db.delegatedQuestions.get(
      pairedRouted.delegatedQuestion!.id
    )!.current_message_id!
    await h.callOrch('orchestration.reply', { id: qPaired, action: 'forward' }, BRAVO_HOME)
    expect(h.db.delegatedQuestions.get(pairedRouted.delegatedQuestion!.id)!.status).toBe(
      'escalated_needs_you'
    )
    expect(h.db.delegatedQuestions.get(pairedRouted.delegatedQuestion!.id)!.escalation_reason).toBe(
      'chain_exhausted'
    )
    expect(h.itemsStore.get(pairedChild.item.uid)!.status).toBe('needs_you')
  })
})
