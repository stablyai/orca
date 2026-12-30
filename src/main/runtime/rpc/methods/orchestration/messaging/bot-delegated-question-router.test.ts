import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { isOwnerSourcedBotItemMail } from '#shared/bots/items/bot-item-owner'
import { botMemoryRowSource } from '#shared/bots/turns/bot-memory-source'
import { mailNoticeMessage } from '../../../../orchestration/mailbox/structured-mail/structured-mail-sender-evidence'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import { MAX_DELEGATION_HOPS } from '../../../../../bots/requests/delegated-question-types'
import type * as RecipientRouting from './recipient-routing'
import {
  ALPHA_HOME,
  BRAVO_HOME,
  BRAVO_NEW_CHAT,
  BRAVO_SIBLING,
  CHARLIE_HOME,
  createDelegatedQuestionHarness,
  journalMailWake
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

function parseJson<T>(raw: string): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test parses host-written JSON payloads/records.
  return JSON.parse(raw) as T
}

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

describe('delegated task question routing', () => {
  let h: ReturnType<typeof createDelegatedQuestionHarness>

  beforeEach(() => {
    h = createDelegatedQuestionHarness(state)
  })

  afterEach(() => {
    h?.dispose()
  })

  it('Edge Case 1a: routes 2-hop question via `bot item add --for` and delivers single non-owner answer', async () => {
    const added = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Ship release notes', doneMeans: 'Published to changelog', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )

    const routed = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(added.item.number), status: 'needs_you', ask: ASK_SAMPLE },
      h.botCtx(BRAVO_HOME)
    )

    expect(routed.item.status).toBe('waiting')
    expect(routed.delegatedQuestion).toMatchObject({
      status: 'routing',
      routedToBotName: 'Alpha'
    })
    expect(h.notifications).toHaveLength(0)

    const alphaInbox = h.db.inbox.getAllMessages(`orca_session_id:${ALPHA_HOME}`)
    expect(alphaInbox).toHaveLength(1)
    const q1 = alphaInbox[0]!
    expect(q1.type).toBe('question')
    expect(q1.body).toContain('Ship release notes')
    expect(q1.body).toContain(`item:${added.item.number}`)
    const q1Payload = parseJson<{ botRequest: Record<string, string> }>(q1.payload!)
    expect(q1Payload.botRequest.kind).toContain('delegated-question')
    expect(q1Payload.botRequest.authority).toContain('NOT owner authority')

    // Alpha answers directly.
    await h.callOrch(
      'orchestration.reply',
      { id: q1.id, body: 'Use Canary 10% first.' },
      ALPHA_HOME
    )

    const updatedItem = h.itemsStore.get(added.item.uid)!
    expect(updatedItem.status).toBe('working')
    const events = h.itemsStore.events(added.item.uid, 0, 20)
    const botAnswerEvent = events.find(
      (e) => e.kind === 'commented' && e.data.delegatedQuestionId === routed.delegatedQuestion!.id
    )
    expect(botAnswerEvent).toBeDefined()
    expect(botAnswerEvent!.actor).toEqual({ kind: 'bot', botId: 'alpha', chatId: ALPHA_HOME })
    expect(botAnswerEvent!.data.ownerSourced).toBe(false)

    // Single reply mail delivered to Bravo with strict non-owner provenance.
    const bravoReplies = h.db.inbox
      .getAllMessages(`orca_session_id:${BRAVO_HOME}`)
      .filter((m) => m.reply_to === q1.id)
    expect(bravoReplies).toHaveLength(1)
    const reply = bravoReplies[0]!
    expect(reply.body).toBe('Use Canary 10% first.')
    const replyPayload = parseJson<{ ownerSourced: boolean; botAnswer: Record<string, string> }>(
      reply.payload!
    )
    expect(replyPayload.ownerSourced).toBe(false)
    expect(replyPayload.botAnswer.authority).toContain('NOT your human owner')
    const notice = mailNoticeMessage(reply)
    expect(notice.ownerSourced).toBeUndefined()
    const replyFrom = {
      kind: 'agent' as const,
      senders: [
        {
          party: { address: reply.from_handle, terminalHandle: null, orcaSessionId: null },
          name: 'Alpha',
          bot: true as const
        }
      ],
      orchestration: {
        message: 'mail-notice' as const,
        mailbox: `orca_session_id:${BRAVO_HOME}`,
        dispatchId: null,
        messages: [notice]
      }
    }
    expect(isOwnerSourcedBotItemMail(replyFrom)).toBe(false)
    expect(
      botMemoryRowSource({
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: reply.body }],
        from: replyFrom
      })
    ).toEqual({ place: 'another agent' })

    // Second reply to same question is refused (single-delivery invariant).
    await expect(
      h.callOrch('orchestration.reply', { id: q1.id, body: 'Second answer' }, ALPHA_HOME)
    ).rejects.toThrow(/already answered/i)
  })

  it('Edge Case 1b: captures lineage for `handoff --chat new` + worker-report turn `bot item add`', async () => {
    const sent = await h.callOrch<SendMsgRes>(
      'orchestration.send',
      {
        to: 'bot:Bravo',
        chat: 'new',
        type: 'handoff',
        subject: 'Investigate build',
        body: 'Check why build failed'
      },
      ALPHA_HOME
    )

    // Verify `delegated_from_request_id` stamped ONLY on `--chat new`, never Home Chat.
    expect(
      h.db.botConversationActsFor.getBotConversationActsFor(BRAVO_NEW_CHAT)?.delegatedFromRequestId
    ).toBe(sent.message.id)
    expect(
      h.db.botConversationActsFor.getBotConversationActsFor(BRAVO_HOME)?.delegatedFromRequestId
    ).toBeUndefined()

    // Even on a worker-report turn in `--chat new` (no waking request directly in newest turn),
    // Bravo's `bot item add` still resolves the opening `--chat new` handoff.
    state.journals[BRAVO_NEW_CHAT] = [
      journalMailWake(
        'worker-report-1',
        'msg_w1',
        'dispatch:ctx_w1',
        `orca_session_id:${BRAVO_NEW_CHAT}`
      )
    ]
    const added = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Fix build script' },
      h.botCtx(BRAVO_NEW_CHAT)
    )

    const routed = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(added.item.number), status: 'needs_you', comment: 'Which node version?' },
      h.botCtx(BRAVO_NEW_CHAT)
    )
    expect(routed.item.status).toBe('waiting')
    expect(routed.delegatedQuestion?.routedToBotName).toBe('Alpha')
  })

  it('Edge Case 1c & 2: 3-hop chain (`Alpha -> Bravo -> Charlie`) supports `--forward` reuse, answer, `--escalate`, and mixed `reassign`', async () => {
    // Alpha -> Bravo via handoff
    const h1 = await h.callOrch<SendMsgRes>(
      'orchestration.send',
      { to: 'bot:Bravo', type: 'handoff', subject: 'Coordinate launch', body: 'Coordinate launch' },
      ALPHA_HOME
    )
    state.journals[BRAVO_HOME] = [
      journalMailWake('turn-b1', h1.message.id, `orca_session_id:${ALPHA_HOME}`)
    ]

    // Bravo -> Charlie via `bot item add --for`
    const itemC = await h.callItem<AddItemRes>(
      'bots.items.add',
      {
        title: 'Prepare launch checklist',
        doneMeans: 'Checklist signed off',
        forBot: 'bot:Charlie'
      },
      h.botCtx(BRAVO_HOME)
    )

    // Charlie hits blocker -> routed to Bravo (same dq_id across hops)
    const r1 = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(itemC.item.number), status: 'needs_you', ask: ASK_SAMPLE },
      h.botCtx(CHARLIE_HOME)
    )
    expect(r1.delegatedQuestion?.routedToBotName).toBe('Bravo')
    const dqId = r1.delegatedQuestion!.id
    const q1 = h.db.delegatedQuestions.get(dqId)!.current_message_id!
    const q1Record = parseJson<BotRequestRecord>(h.db.botRequests.getBotRequest(q1)!.record)
    expect(q1Record.delegatedQuestion?.canForwardUp).toBe(true)
    expect(q1Record.delegatedQuestion?.upstreamBotName).toBe('Alpha')

    // Bravo passes up with `--forward` + extra context -> reuses SAME dqId!
    await h.callOrch(
      'orchestration.reply',
      { id: q1, action: 'forward', body: 'Verified staging logs; needs Alpha release policy.' },
      BRAVO_HOME
    )
    const afterForward = h.db.delegatedQuestions.get(dqId)!
    expect(afterForward.status).toBe('routing')
    expect(afterForward.current_bot_id).toBe('alpha')
    expect(afterForward.hop_count).toBe(2)
    const q2 = afterForward.current_message_id!
    expect(q2).not.toBe(q1)
    expect(h.db.botRequestOutcomes.getBotRequestOutcome(q1)).toBe('answered')
    const q2Record = parseJson<BotRequestRecord>(h.db.botRequests.getBotRequest(q2)!.record)
    expect(q2Record.delegatedQuestion?.canForwardUp).toBe(false)

    // Alpha escalates once with `--escalate` -> single Needs you on Charlie's item!
    await h.callOrch(
      'orchestration.reply',
      { id: q2, action: 'escalate', body: 'Requires owner launch sign-off.' },
      ALPHA_HOME
    )
    const escalated = h.db.delegatedQuestions.get(dqId)!
    expect(escalated.status).toBe('escalated_needs_you')
    expect(escalated.escalation_reason).toBe('bot_escalated')
    expect(h.notifications).toHaveLength(1)

    const needsYouItem = h.itemsStore.get(itemC.item.uid)!
    expect(needsYouItem.status).toBe('needs_you')
    const questionEvent = h.itemsStore
      .events(itemC.item.uid, 0, 30)
      .find((e) => e.id === needsYouItem.questionEvent)!
    expect(String(questionEvent.data.text)).toContain('Prepare launch checklist')
    expect(String(questionEvent.data.text)).toContain(`item:${itemC.item.number}`)
    expect(String(questionEvent.data.text)).toContain('Verified staging logs')
    expect(String(questionEvent.data.text)).toContain('Requires owner launch sign-off')
    // Preserves BotItemAsk decisions/options/recommended verbatim!
    expect(questionEvent.data.ask).toMatchObject({ questions: ASK_SAMPLE.questions })

    // Edge Case 9: late bot reply after escalation is rejected and leaves Needs you untouched!
    await expect(
      h.callOrch('orchestration.reply', { id: q2, body: 'Nevermind do Canary' }, ALPHA_HOME)
    ).rejects.toThrow(/already escalated/i)
    expect(h.itemsStore.get(itemC.item.uid)!.status).toBe('needs_you')

    // Human owner answers via bots.items.owner.comment -> answered_by_owner + ownerSourced: true!
    await h.callItem(
      'bots.items.owner.comment',
      { item: String(itemC.item.number), text: 'Canary 10%' },
      h.ownerCtx()
    )
    await h.sendOwedMail()
    expect(h.db.delegatedQuestions.get(dqId)!.status).toBe('answered_by_owner')
    expect(h.db.delegatedQuestions.get(dqId)!.answer_source).toBe('owner')
    expect(h.itemsStore.get(itemC.item.uid)!.status).toBe('working')
    const ownerMail = h.db.inbox
      .getAllMessages(`orca_session_id:${CHARLIE_HOME}`)
      .find((m) => m.from_handle === BOT_ITEM_MAIL_SENDER)!
    expect(mailNoticeMessage(ownerMail).ownerSourced).toBe(true)

    // Also verify mixed-pathway `Alpha --for--> Bravo --reassign--> Charlie` where Alpha answers directly!
    const itemReassigned = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Reassigned 3-hop', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(itemReassigned.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    const rReassign = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(itemReassigned.item.number), status: 'needs_you', comment: 'Need spec' },
      h.botCtx(CHARLIE_HOME)
    )
    expect(rReassign.delegatedQuestion?.routedToBotName).toBe('Bravo')
    const qR1 = h.db.delegatedQuestions.get(rReassign.delegatedQuestion!.id)!.current_message_id!
    await h.callOrch('orchestration.reply', { id: qR1, action: 'forward' }, BRAVO_HOME)
    const afterForwardR = h.db.delegatedQuestions.get(rReassign.delegatedQuestion!.id)!
    expect(afterForwardR.current_bot_id).toBe('alpha')
    await h.callOrch(
      'orchestration.reply',
      { id: afterForwardR.current_message_id!, body: 'Use v2 schema.' },
      ALPHA_HOME
    )
    expect(h.db.delegatedQuestions.get(rReassign.delegatedQuestion!.id)!.status).toBe(
      'answered_by_bot'
    )
    expect(h.itemsStore.get(itemReassigned.item.uid)!.status).toBe('working')
    const charlieAnswer = h.db.inbox
      .getAllMessages(`orca_session_id:${CHARLIE_HOME}`)
      .find((m) => m.reply_to === afterForwardR.current_message_id)
    expect(charlieAnswer?.body).toBe('Use v2 schema.')
  })

  it('Edge Case 3: detects cycles (`A -> B -> A`) and enforces MAX_DELEGATION_HOPS cap', async () => {
    // Reassign cycle: Alpha adds item -> reassigns to Bravo -> Bravo reassigns back to Alpha.
    const added = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Ping-pong task' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(added.item.number), to: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(added.item.number), to: 'bot:Alpha' },
      h.botCtx(BRAVO_HOME)
    )
    const routed = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(added.item.number), status: 'needs_you', comment: 'Blocked' },
      h.botCtx(ALPHA_HOME)
    )
    expect(routed.delegatedQuestion?.routedToBotName).toBe('Bravo')

    // Forwarding from Bravo hits Alpha (already in visited_bots) -> cycle_detected -> escalates once!
    const q1 = h.db.delegatedQuestions.get(routed.delegatedQuestion!.id)!.current_message_id!
    await h.callOrch('orchestration.reply', { id: q1, action: 'forward' }, BRAVO_HOME)
    const row = h.db.delegatedQuestions.get(routed.delegatedQuestion!.id)!
    expect(row.status).toBe('escalated_needs_you')
    expect(row.escalation_reason).toBe('cycle_detected')
    expect(h.itemsStore.get(added.item.uid)!.status).toBe('needs_you')

    // Hop limit cap: synthetic item with MAX_DELEGATION_HOPS reached stops and escalates with hop_limit.
    const hopItem = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Deep chain task', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.reassign',
      { item: String(hopItem.item.number), to: 'bot:Charlie' },
      h.botCtx(BRAVO_HOME)
    )
    const deep = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(hopItem.item.number), status: 'needs_you', comment: 'Deep blocker' },
      h.botCtx(CHARLIE_HOME)
    )
    h.db.db
      .prepare('UPDATE delegated_questions SET hop_count = ? WHERE id = ?')
      .run(MAX_DELEGATION_HOPS, deep.delegatedQuestion!.id)
    const qDeep = h.db.delegatedQuestions.get(deep.delegatedQuestion!.id)!.current_message_id!
    await h.callOrch('orchestration.reply', { id: qDeep, action: 'forward' }, BRAVO_HOME)
    expect(h.db.delegatedQuestions.get(deep.delegatedQuestion!.id)!.escalation_reason).toBe(
      'hop_limit'
    )
  })

  it('Edge Cases 4 & 10: leaves direct user items, owner-reassigned items, and same-bot sibling chats untouched', async () => {
    // 1. Direct user task on Bravo Home Chat
    const direct = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Direct owner task' },
      h.botCtx(BRAVO_HOME)
    )
    const directSet = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(direct.item.number), status: 'needs_you', comment: 'Owner decision?' },
      h.botCtx(BRAVO_HOME)
    )
    expect(directSet.item.status).toBe('needs_you')
    expect(directSet.delegatedQuestion).toBeUndefined()

    // 2. Same-bot sibling chat (`--for bot:me --chat <sibling>`)
    const sibling = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Sibling chat task', forBot: 'bot:me', chat: BRAVO_SIBLING },
      h.botCtx(BRAVO_HOME)
    )
    const siblingSet = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(sibling.item.number), status: 'needs_you', comment: 'Owner check?' },
      h.botCtx(BRAVO_SIBLING)
    )
    expect(siblingSet.item.status).toBe('needs_you')
    expect(siblingSet.delegatedQuestion).toBeUndefined()

    // 3. Delegated item later reassigned by human owner -> clears delegation -> direct Needs you
    const delegated = await h.callItem<AddItemRes>(
      'bots.items.add',
      { title: 'Originally delegated', forBot: 'bot:Bravo' },
      h.botCtx(ALPHA_HOME)
    )
    await h.callItem(
      'bots.items.owner.reassign',
      { item: String(delegated.item.number), assignee: { kind: 'bot', botId: 'charlie' } },
      h.ownerCtx()
    )
    const afterOwnerReassign = await h.callItem<SetItemRes>(
      'bots.items.set',
      { item: String(delegated.item.number), status: 'needs_you', comment: 'Owner question?' },
      h.botCtx(CHARLIE_HOME)
    )
    expect(afterOwnerReassign.item.status).toBe('needs_you')
    expect(afterOwnerReassign.delegatedQuestion).toBeUndefined()
  })
})
