/** The notice an agent question's asker gets when its taker stopped without answering, or never
 *  read it: worded from the taker's last turn, sent by the asker's own route with its outcome. */

import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { QuestionNoticeWriter } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { liveLineageSession } from '../../../../orchestration/mailbox/questions/question-party-facts'
import {
  chatMayAnswerAfterPerson,
  type ChatStateReader
} from '../../../../../native-chat/agent-session-wire/observations/chat-turn-running'
import {
  BOT_REQUEST_DROP_REASONS,
  type BotRequestNoticeWhy
} from '../../../../../bots/requests/bot-request-view'
import { botTurnFailuresReported } from '../../../../../bots/requests/bot-turn-failure-reports'
import { botRequestRecord } from './bot-request-record'
import { ensureSenderRecords, tellSender, tellSenderHeld } from './bot-request-sender-notice'

type FailureWords = {
  requestId: string
  why: 'failed' | 'failed-continues'
  reason?: string
}

/** Why each chat's latest turn failed, as its failure report worded it: the latest per chat. */
const failures = new Map<string, FailureWords>()

export function noteBotQuestionFailure(sessionId: string, words: FailureWords): void {
  failures.delete(sessionId)
  failures.set(sessionId, words)
  // Only a chat's latest turn is worded, so the oldest chats' words can go.
  for (const oldest of failures.keys()) {
    if (failures.size <= 256) {
      break
    }
    failures.delete(oldest)
  }
}

function isDropReason(why: string): why is (typeof BOT_REQUEST_DROP_REASONS)[number] {
  return BOT_REQUEST_DROP_REASONS.some((reason) => reason === why)
}

type NoticeWords = {
  why: BotRequestNoticeWhy
  reason?: string
  /** Its owner is being asked, so it may still answer. */
  awaitsPerson?: boolean
}

async function noticeWords(taker: string, readChat?: ChatStateReader): Promise<NoticeWords> {
  if (taker.startsWith('dropped:')) {
    const why = taker.slice('dropped:'.length)
    return { why: isDropReason(why) ? why : 'withdrawn' }
  }
  if (!taker.startsWith('session:')) {
    return { why: 'ended' }
  }
  const live = liveLineageSession(taker.slice('session:'.length))
  // A read that fails words the notice generically and never holds it.
  const state = await Promise.resolve()
    .then(() => readChat?.(live))
    .catch(() => null)
  const awaitsPerson = state ? chatMayAnswerAfterPerson(state) : false
  const request = state?.latestRequest
  if (request?.outcome !== 'failure') {
    return { why: 'ended', awaitsPerson }
  }
  await botTurnFailuresReported(live)
  // A failure from before this start has no report here.
  const failure = failures.get(live)
  return failure && failure.requestId === request.id
    ? { why: failure.why, reason: failure.reason, awaitsPerson }
    : { why: 'failed', awaitsPerson }
}

export async function botQuestionNotices(
  runtime: OrcaRuntimeService,
  taker: string,
  messageIds: readonly string[],
  readChat?: ChatStateReader
): Promise<QuestionNoticeWriter> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  await ensureSenderRecords(
    runtime,
    messageIds.map((id) => db.inbox.getMessageById(id))
  )
  const words = await noticeWords(taker, readChat)
  const outcome = taker.startsWith('dropped:') ? 'dropped' : 'unanswered'
  return ({ messageId }) => {
    const message = db.inbox.getMessageById(messageId)
    if (!message) {
      return 'told'
    }
    const record = botRequestRecord(db, messageId)
    const goesOn = outcome === 'unanswered' && Boolean(record?.limitTurn)
    const resetReason = goesOn && words.why === 'failed-continues' ? words.reason : undefined
    // A sender that can be told the request is still open waits for its end; any other ends now.
    const held =
      resetReason || (words.awaitsPerson && !goesOn)
        ? tellSenderHeld(runtime, db, message, resetReason)
        : null
    if (held || goesOn) {
      return held === 'unverified' ? 'unverified' : 'held'
    }
    const { why, reason } =
      outcome === 'unanswered' && record?.limitReason
        ? { why: 'failed' as const, reason: record.limitReason }
        : words
    return tellSender(runtime, db, message, outcome, why, reason) ? 'told' : 'unverified'
  }
}
