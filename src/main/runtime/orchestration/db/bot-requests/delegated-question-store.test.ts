import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  delegatedQuestionDedupeKey,
  parseDelegatedQuestionAsk,
  parseDelegatedQuestionHopNotes,
  parseDelegatedQuestionStringList
} from './delegated-question-store'

describe('DelegatedQuestionStore', () => {
  let db: OrchestrationDb

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    db?.close()
  })

  const ask = {
    context: 'Deploy target unclear.',
    questions: [
      {
        prompt: 'Which environment should receive this build?',
        options: [{ label: 'Staging' }, { label: 'Production' }],
        recommended: 0
      }
    ]
  }

  it('persists delegated_from_request_id on bot_conversation_acts_for', () => {
    db.botConversationActsFor.recordBotConversationActsFor('chat-new-1', {
      actsFor: [{ kind: 'owner' }],
      delegatedFromRequestId: 'msg_handoff_1'
    })
    expect(db.botConversationActsFor.getBotConversationActsFor('chat-new-1')).toEqual({
      actsFor: [{ kind: 'owner' }],
      delegatedFromRequestId: 'msg_handoff_1'
    })
  })

  it('computes stable dedupe keys across whitespace normalization and distinguishes different asks and images', () => {
    const k1 = delegatedQuestionDedupeKey('item-1', '  Need   config ', ask)
    const k2 = delegatedQuestionDedupeKey('item-1', 'Need config', {
      ...ask,
      context: '  Deploy target unclear.  '
    })
    const k3 = delegatedQuestionDedupeKey('item-1', 'Different blocker', undefined)
    const kImgA = delegatedQuestionDedupeKey('item-1', 'Need config', ask, [
      { path: '/tmp/a.png' },
      { path: '/tmp/b.png' }
    ])
    const kImgAReordered = delegatedQuestionDedupeKey('item-1', 'Need config', ask, [
      { path: '/tmp/b.png' },
      { path: '/tmp/a.png' }
    ])
    const kImgB = delegatedQuestionDedupeKey('item-1', 'Need config', ask, [{ path: '/tmp/c.png' }])
    expect(k1).toBe(k2)
    expect(k1).not.toBe(k3)
    expect(kImgA).toBe(kImgAReordered)
    expect(kImgA).not.toBe(k1)
    expect(kImgA).not.toBe(kImgB)
  })

  it('atomically creates and reuses open rows by (origin_item_uid, dedupe_key)', () => {
    const dedupeKey = delegatedQuestionDedupeKey('item-1', 'Deploy target?', ask)
    const first = db.delegatedQuestions.createOrReuse({
      originItemUid: 'item-1',
      originItemNumber: 30,
      originBotId: 'bot-c',
      originChatId: 'chat-c',
      originHandoffId: 'msg_h1',
      dedupeKey,
      goal: 'Ship release',
      blocker: 'Deploy target?',
      ask,
      status: 'routing',
      currentBotId: 'bot-b',
      currentChatId: 'chat-b',
      currentHandoffId: 'msg_h1',
      currentMessageId: 'msg_q1',
      visitedBots: ['bot-c', 'bot-b'],
      visitedHandoffs: ['msg_h1'],
      hopCount: 1
    })
    expect(first.kind).toBe('created')
    expect(parseDelegatedQuestionAsk(first.row.ask_json)).toEqual(ask)
    expect(parseDelegatedQuestionStringList(first.row.visited_bots_json)).toEqual([
      'bot-c',
      'bot-b'
    ])

    const second = db.delegatedQuestions.createOrReuse({
      originItemUid: 'item-1',
      originItemNumber: 30,
      originBotId: 'bot-c',
      originChatId: 'chat-c',
      originHandoffId: 'msg_h1',
      dedupeKey,
      goal: 'Ship release',
      blocker: 'Deploy target?',
      ask,
      status: 'routing',
      visitedBots: ['bot-c', 'bot-b'],
      visitedHandoffs: ['msg_h1'],
      hopCount: 1
    })
    expect(second.kind).toBe('reused')
    expect(second.row.id).toBe(first.row.id)
    expect(db.delegatedQuestions.getRoutingByCurrentMessageId('msg_q1')?.id).toBe(first.row.id)
  })

  it('enforces single-delivery bot answer lock and blocks subsequent escalation or second answer', () => {
    const dedupeKey = delegatedQuestionDedupeKey('item-2', 'Need color', undefined)
    const { row } = db.delegatedQuestions.createOrReuse({
      originItemUid: 'item-2',
      originItemNumber: 31,
      originBotId: 'bot-b',
      originChatId: 'chat-b',
      originHandoffId: 'msg_h2',
      dedupeKey,
      goal: 'Design card',
      blocker: 'Need color',
      status: 'routing',
      currentBotId: 'bot-a',
      currentChatId: 'chat-a',
      currentHandoffId: 'msg_h2',
      currentMessageId: 'msg_q2',
      visitedBots: ['bot-b', 'bot-a'],
      visitedHandoffs: ['msg_h2'],
      hopCount: 1
    })

    // Wrong message id fails.
    expect(
      db.delegatedQuestions.recordBotAnswer(row.id, {
        expectedMessageId: 'msg_wrong',
        answerBotId: 'bot-a',
        answerBody: 'Blue'
      }).claimed
    ).toBe(false)

    // First valid answer claims delivery.
    const answered = db.delegatedQuestions.recordBotAnswer(row.id, {
      expectedMessageId: 'msg_q2',
      answerBotId: 'bot-a',
      answerBody: 'Blue'
    })
    expect(answered.claimed).toBe(true)
    expect(answered.row?.status).toBe('answered_by_bot')
    expect(answered.row?.answer_source).toBe('bot')
    expect(answered.row?.answer_bot_id).toBe('bot-a')
    expect(answered.row?.answer_delivered_at).toBeTruthy()

    // Second answer and escalation both fail atomically.
    expect(
      db.delegatedQuestions.recordBotAnswer(row.id, {
        expectedMessageId: 'msg_q2',
        answerBotId: 'bot-a',
        answerBody: 'Red'
      }).claimed
    ).toBe(false)
    expect(db.delegatedQuestions.claimEscalation(row.id, { reason: 'bot_escalated' }).claimed).toBe(
      false
    )

    // After terminal resolution, a brand-new row with the same dedupe key may be created later.
    const later = db.delegatedQuestions.createOrReuse({
      originItemUid: 'item-2',
      originItemNumber: 31,
      originBotId: 'bot-b',
      originChatId: 'chat-b',
      originHandoffId: 'msg_h2',
      dedupeKey,
      goal: 'Design card',
      blocker: 'Need color',
      status: 'routing',
      visitedBots: ['bot-b', 'bot-a'],
      visitedHandoffs: ['msg_h2'],
      hopCount: 1
    })
    expect(later.kind).toBe('created')
    expect(later.row.id).not.toBe(row.id)
  })

  it('enforces at-most-once escalation, blocks late bot replies, and marks owner answers', () => {
    const dedupeKey = delegatedQuestionDedupeKey('item-3', 'Approve budget?', ask)
    const { row } = db.delegatedQuestions.createOrReuse({
      originItemUid: 'item-3',
      originItemNumber: 32,
      originBotId: 'bot-c',
      originChatId: 'chat-c',
      originHandoffId: 'msg_h3',
      dedupeKey,
      goal: 'Buy domain',
      blocker: 'Approve budget?',
      ask,
      status: 'routing',
      currentBotId: 'bot-b',
      currentChatId: 'chat-b',
      currentHandoffId: 'msg_h3',
      currentMessageId: 'msg_q3',
      visitedBots: ['bot-c', 'bot-b'],
      visitedHandoffs: ['msg_h3'],
      hopCount: 1
    })

    const notes = [
      { botId: 'bot-b', botName: 'Bravo', action: 'escalated' as const, note: 'Over cap' }
    ]
    const firstEscalation = db.delegatedQuestions.claimEscalation(row.id, {
      reason: 'bot_escalated',
      hopNotes: notes,
      expectedMessageId: 'msg_q3'
    })
    expect(firstEscalation.claimed).toBe(true)
    expect(firstEscalation.row?.status).toBe('escalated_needs_you')
    expect(firstEscalation.row?.escalation_reason).toBe('bot_escalated')
    expect(parseDelegatedQuestionHopNotes(firstEscalation.row!.hop_notes_json)).toEqual(notes)

    // Second escalation and late bot reply both fail.
    expect(db.delegatedQuestions.claimEscalation(row.id, { reason: 'unanswered' }).claimed).toBe(
      false
    )
    expect(
      db.delegatedQuestions.recordBotAnswer(row.id, {
        expectedMessageId: 'msg_q3',
        answerBotId: 'bot-b',
        answerBody: 'Late bot reply'
      }).claimed
    ).toBe(false)

    db.delegatedQuestions.attachNeedsYouEvent(row.id, 'item-3', 42)
    expect(db.delegatedQuestions.get(row.id)?.needs_you_event_id).toBe(42)

    expect(db.delegatedQuestions.recordOwnerAnswer('item-3', 'Approved by owner')).toBe(1)
    const finalRow = db.delegatedQuestions.get(row.id)!
    expect(finalRow.status).toBe('answered_by_owner')
    expect(finalRow.answer_source).toBe('owner')
    expect(finalRow.answer_body).toBe('Approved by owner')
  })

  it('cancels open rows by origin item or origin bot', () => {
    const create = (originItemUid: string, originBotId: string, msgId: string) =>
      db.delegatedQuestions.createOrReuse({
        originItemUid,
        originItemNumber: 1,
        originBotId,
        originChatId: `chat-${originBotId}`,
        originHandoffId: null,
        dedupeKey: `k-${originItemUid}`,
        goal: 'Goal',
        blocker: 'Blocker',
        status: 'routing',
        currentBotId: 'bot-a',
        currentChatId: 'chat-a',
        currentHandoffId: null,
        currentMessageId: msgId,
        visitedBots: [originBotId, 'bot-a'],
        visitedHandoffs: [],
        hopCount: 1
      }).row

    const r1 = create('item-a', 'bot-c', 'msg_qa')
    const r2 = create('item-b', 'bot-c', 'msg_qb')
    const r3 = create('item-c', 'bot-d', 'msg_qc')

    const canceledItem = db.delegatedQuestions.cancelByOriginItem('item-a')
    expect(canceledItem.map((r) => r.id)).toEqual([r1.id])
    expect(db.delegatedQuestions.get(r1.id)?.status).toBe('canceled')

    const canceledBot = db.delegatedQuestions.cancelByOriginBot('bot-c')
    expect(canceledBot.map((r) => r.id)).toEqual([r2.id])
    expect(db.delegatedQuestions.get(r2.id)?.status).toBe('canceled')
    expect(db.delegatedQuestions.get(r3.id)?.status).toBe('routing')
  })

  it('enforces expectedMessageId CAS on setCurrentHop and lists stranded rows for startup recovery', () => {
    const { row: unbound } = db.delegatedQuestions.createOrReuse({
      originItemUid: 'item-cas',
      originItemNumber: 40,
      originBotId: 'bot-c',
      originChatId: 'chat-c',
      originHandoffId: null,
      dedupeKey: 'k-cas',
      goal: 'Goal',
      blocker: 'Blocker',
      status: 'routing',
      currentBotId: 'bot-b',
      currentChatId: 'chat-b',
      currentHandoffId: null,
      currentMessageId: null,
      visitedBots: ['bot-c', 'bot-b'],
      visitedHandoffs: [],
      hopCount: 1
    })
    // Unbound routing row appears in stranded recovery list.
    expect(db.delegatedQuestions.listStrandedForRecovery().map((r) => r.id)).toContain(unbound.id)

    // Mismatched expectedMessageId fails CAS and leaves row untouched.
    expect(
      db.delegatedQuestions.setCurrentHop(unbound.id, {
        expectedMessageId: 'msg_wrong',
        currentBotId: 'bot-a',
        currentChatId: 'chat-a',
        currentHandoffId: null,
        currentMessageId: 'msg_q1',
        visitedBots: ['bot-c', 'bot-b', 'bot-a'],
        visitedHandoffs: [],
        hopCount: 2,
        hopNotes: []
      })
    ).toBe(false)
    expect(db.delegatedQuestions.get(unbound.id)?.current_message_id).toBeNull()

    // Matching expectedMessageId: null binds initial message id.
    expect(
      db.delegatedQuestions.setCurrentHop(unbound.id, {
        expectedMessageId: null,
        currentBotId: 'bot-b',
        currentChatId: 'chat-b',
        currentHandoffId: null,
        currentMessageId: 'msg_q1',
        visitedBots: ['bot-c', 'bot-b'],
        visitedHandoffs: [],
        hopCount: 1,
        hopNotes: []
      })
    ).toBe(true)
    expect(db.delegatedQuestions.listStrandedForRecovery()).toEqual([])

    // Marking current_message_id unanswered surfaces it in listStrandedForRecovery.
    db.botRequestOutcomes.recordBotRequestOutcome('msg_q1', 'unanswered')
    expect(db.delegatedQuestions.listStrandedForRecovery()).toEqual([
      expect.objectContaining({ id: unbound.id, hop_outcome: 'unanswered' })
    ])

    // Matching expectedMessageId advances to q2; stale CAS against q1 then fails.
    expect(
      db.delegatedQuestions.setCurrentHop(unbound.id, {
        expectedMessageId: 'msg_q1',
        currentBotId: 'bot-a',
        currentChatId: 'chat-a',
        currentHandoffId: null,
        currentMessageId: 'msg_q2',
        visitedBots: ['bot-c', 'bot-b', 'bot-a'],
        visitedHandoffs: [],
        hopCount: 2,
        hopNotes: []
      })
    ).toBe(true)
    expect(
      db.delegatedQuestions.setCurrentHop(unbound.id, {
        expectedMessageId: 'msg_q1',
        currentBotId: 'bot-z',
        currentChatId: 'chat-z',
        currentHandoffId: null,
        currentMessageId: 'msg_q3',
        visitedBots: ['bot-c', 'bot-b', 'bot-a', 'bot-z'],
        visitedHandoffs: [],
        hopCount: 3,
        hopNotes: []
      })
    ).toBe(false)
    expect(db.delegatedQuestions.get(unbound.id)?.current_message_id).toBe('msg_q2')

    // Escalated row with needs_you_event_id = NULL surfaces in recovery; disappears once attached.
    db.delegatedQuestions.claimEscalation(unbound.id, { reason: 'unanswered' })
    expect(db.delegatedQuestions.listStrandedForRecovery().map((r) => r.id)).toEqual([unbound.id])
    db.delegatedQuestions.attachNeedsYouEvent(unbound.id, 'item-cas', 99)
    expect(db.delegatedQuestions.listStrandedForRecovery()).toEqual([])
  })
})
