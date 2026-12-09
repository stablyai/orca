// Composes and validates an owner's structured `--reply` / `--text` answer against an open Needs you
// question, producing the exact comment text format the Items UI posts, and runs the strict guarded
// ownerAnswer write transaction.
import {
  botItemEventId,
  isOpenBotItemStatus,
  type BotItemActor,
  type BotItemEventKind,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import {
  botItemLineHeads,
  botItemPicksText,
  botItemQuestionShape,
  botItemQuickReplyText,
  type BotItemDecision,
  type BotItemQuestionShape
} from '../../shared/bots/bot-item-ask'
import { botItemAnswersText, botItemRideAlongText } from '../../shared/bots/bot-item-answer-lines'
import type SyncDatabase from '../sqlite/sync-database'
import { BotItemError } from './bot-item-error'
import { assertBotItemText, type BotItemOwnerActor } from './bot-items-input'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

export type OwnerAnswerTextInput = {
  replies?: readonly string[]
  text?: string
}

export type BotItemOwnerAnswerInput = {
  /** The open Needs you question event id; refused if stale or item is no longer Needs you. */
  questionEventId: number
  /** Quick-reply option label(s) to pick. */
  replies?: readonly string[]
  /** Freeform owner reply text, alone or alongside `replies`. */
  text?: string
  /** Client-supplied idempotency key; a matching retry returns the recorded answer without duplicating it. */
  idempotencyKey?: string
}

export type BotItemOwnerAnswerOutcome = {
  uid: string
  eventId: number
  replayed: boolean
}

export type OwnerAnswerStoreOps = {
  db: SyncDatabase
  requireItem: (uid: string) => BotItemRecord
  endSnooze: (uid: string, actor: BotItemOwnerActor, now: number) => void
  writeStatus: (
    uid: string,
    status: BotItemStatus,
    questionEvent: number | null,
    actor: BotItemOwnerActor,
    now: number
  ) => void
  appendEvent: (
    uid: string,
    kind: BotItemEventKind,
    actor: BotItemActor,
    data: Record<string, unknown>,
    mail: boolean,
    now: number
  ) => number
}

function botQuestionEvent(db: SyncDatabase, eventId: number): BotItemEventRecord | null {
  const row = db.prepare('SELECT * FROM item_events WHERE id = ?').get(eventId)
  const event = row === undefined ? null : eventRecordOf(row)
  return event?.actor.kind === 'bot' ? event : null
}

function ownerCommentEventByRequest(
  db: SyncDatabase,
  uid: string,
  requestId: string
): BotItemEventRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM item_events WHERE item_uid = ? AND kind = 'commented'
         AND json_extract(data, '$.requestId') = ? LIMIT 1`
    )
    .get(uid, requestId)
  return row === undefined ? null : eventRecordOf(row)
}

function findDecisionOption(decision: BotItemDecision, label: string) {
  return decision.replies.find((option) => option.label === label) ?? null
}

function matchReplyToDecision(
  shape: BotItemQuestionShape,
  rawReply: string,
  claimed: readonly boolean[]
): { index: number; label: string } {
  // Check unambiguous exact option labels first so an option label containing "→" matches directly.
  const exactMatches = shape.decisions.flatMap((decision, index) => {
    const option = findDecisionOption(decision, rawReply)
    return option ? [{ index, label: option.label }] : []
  })
  if (exactMatches.length === 1) {
    return exactMatches[0]!
  }

  // Fall back to qualified "<question> → <label>" matching, preserving named-line order across
  // repeated question heads (longest head wins; equal-length heads advance to the next unclaimed).
  const heads = botItemLineHeads(shape, rawReply)
  let best = -1
  heads.forEach((head, index) => {
    if (head === undefined) {
      return
    }
    const bestLength = best === -1 ? -1 : (heads[best]?.length ?? -1)
    const longer = head.length > bestLength
    const free = head.length === bestLength && claimed[best] && !claimed[index]
    if (longer || free) {
      best = index
    }
  })
  if (best !== -1) {
    const decision = shape.decisions[best]!
    const head = heads[best]!
    const words = rawReply.slice(head.length).trim()
    const option = findDecisionOption(decision, words)
    if (!option) {
      const available = decision.replies.map((entry) => entry.label).join(', ')
      throw new BotItemError(
        'invalid_argument',
        available
          ? `Unknown --reply ${JSON.stringify(rawReply)}. Available options for ${JSON.stringify(decision.question)}: ${available}.`
          : `Question ${JSON.stringify(decision.question)} has no quick-reply options; pass --text instead.`
      )
    }
    return { index: best, label: option.label }
  }

  if (exactMatches.length > 1) {
    throw new BotItemError(
      'invalid_argument',
      `Reply ${JSON.stringify(rawReply)} matches multiple questions; prefix it with "<question> → ${rawReply}".`
    )
  }
  const available = shape.decisions.flatMap((decision) =>
    decision.replies.map((option) => option.label)
  )
  throw new BotItemError(
    'invalid_argument',
    available.length > 0
      ? `Unknown --reply ${JSON.stringify(rawReply)}. Available options: ${[...new Set(available)].join(', ')}.`
      : 'This question has no quick-reply options; pass --text instead.'
  )
}

/** Validates `replies` and `text` against `question` and returns the owner comment text to store. */
export function resolveOwnerAnswerText(
  question: BotItemEventRecord,
  input: OwnerAnswerTextInput
): string {
  const rawReplies = (input.replies ?? []).map((entry) => entry.trim())
  if (rawReplies.some((entry) => entry.length === 0)) {
    throw new BotItemError('invalid_argument', '--reply must not be empty.')
  }
  const rawText = input.text?.trim() ?? ''
  if (rawReplies.length === 0 && !rawText) {
    throw new BotItemError('invalid_argument', 'Provide --reply, --text, or both.')
  }
  if (rawReplies.length === 0) {
    assertBotItemText('text', rawText)
    return rawText
  }

  const shape = botItemQuestionShape(question.data)
  if (shape.decisions.length === 0) {
    throw new BotItemError(
      'invalid_argument',
      'This question has no quick-reply options; pass --text instead.'
    )
  }

  const chosenByDecision = shape.decisions.map(() => new Set<string>())
  const claimedByDecision = shape.decisions.map(() => false)
  for (const rawReply of rawReplies) {
    const matched = matchReplyToDecision(shape, rawReply, claimedByDecision)
    const decision = shape.decisions[matched.index]!
    const chosen = chosenByDecision[matched.index]!
    if (!decision.multi && chosen.size > 0 && !chosen.has(matched.label)) {
      throw new BotItemError(
        'invalid_argument',
        shape.decisions.length === 1
          ? 'This question accepts a single --reply option.'
          : `Question ${JSON.stringify(decision.question)} accepts a single --reply option.`
      )
    }
    chosen.add(matched.label)
    claimedByDecision[matched.index] = true
  }

  const picks = shape.decisions.map((decision, index) => {
    const chosen = chosenByDecision[index]!
    return chosen.size === 0 ? null : botItemPicksText(decision.replies, chosen)
  })

  let resolved: string
  if (shape.decisions.length === 1) {
    const decision = shape.decisions[0]!
    const pick = picks[0]!
    if (rawText) {
      resolved = botItemRideAlongText(shape, [pick], rawText)
    } else if (decision.multi) {
      resolved = pick
    } else {
      const option = findDecisionOption(decision, pick)!
      resolved = botItemQuickReplyText(shape, decision, option)
    }
  } else {
    resolved = rawText
      ? botItemRideAlongText(shape, picks, rawText)
      : botItemAnswersText(shape, picks)
  }

  assertBotItemText('text', resolved)
  return resolved
}

/** Runs the strict status/question-guarded owner answer write inside a store transaction. */
export function runOwnerAnswer(
  ops: OwnerAnswerStoreOps,
  uid: string,
  input: BotItemOwnerAnswerInput,
  actor: BotItemOwnerActor,
  now: number
): BotItemOwnerAnswerOutcome {
  const item = ops.requireItem(uid)
  const requestId = input.idempotencyKey?.trim() || undefined
  if (requestId !== undefined) {
    const existing = ownerCommentEventByRequest(ops.db, uid, requestId)
    if (existing !== null) {
      const expectedAnswers = botItemEventId(input.questionEventId)
      const asked = botQuestionEvent(ops.db, input.questionEventId)
      if (existing.data.answers !== expectedAnswers || asked === null) {
        throw new BotItemError(
          'request_mismatch',
          `Idempotency key ${JSON.stringify(requestId)} was already used for a different answer on item ${item.number}.`
        )
      }
      let expectedText: string
      try {
        expectedText = resolveOwnerAnswerText(asked, input)
      } catch {
        throw new BotItemError(
          'request_mismatch',
          `Idempotency key ${JSON.stringify(requestId)} was already used with a different answer on item ${item.number}.`
        )
      }
      if (existing.data.text !== expectedText) {
        throw new BotItemError(
          'request_mismatch',
          `Idempotency key ${JSON.stringify(requestId)} was already used with a different answer on item ${item.number}.`
        )
      }
      return { uid, eventId: existing.id, replayed: true }
    }
  }

  if (!isOpenBotItemStatus(item.status)) {
    throw new BotItemError('item_closed', `Item ${item.number} is closed.`)
  }
  if (item.status !== 'needs_you') {
    throw new BotItemError('item_changed', `Item ${item.number} is no longer in Needs you status.`)
  }
  const question = item.questionEvent !== null ? botQuestionEvent(ops.db, item.questionEvent) : null
  if (question === null) {
    throw new BotItemError('item_changed', `Item ${item.number} has no open question to answer.`)
  }
  if (question.id !== input.questionEventId) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} is waiting on question ${botItemEventId(question.id)}, not ${botItemEventId(input.questionEventId)}.`
    )
  }

  const commentText = resolveOwnerAnswerText(question, input)
  const answers = botItemEventId(question.id)
  const askedIn = question.data.askedInConversation
  const commentData = {
    text: commentText,
    ...(requestId === undefined ? {} : { requestId }),
    answers,
    ...(typeof askedIn === 'string' ? { askedInConversation: askedIn } : {})
  }
  const eventId = ops.appendEvent(item.uid, 'commented', actor, commentData, true, now)
  ops.endSnooze(uid, actor, now)
  ops.writeStatus(uid, 'working', null, actor, now)
  ops.appendEvent(
    uid,
    'status',
    actor,
    { from: item.status, to: 'working', cause: 'answer' },
    true,
    now
  )
  return { uid, eventId, replayed: false }
}
