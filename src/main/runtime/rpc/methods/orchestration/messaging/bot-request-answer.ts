/** Recording a bot's reply or external thread post as the answer to a request. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  botAnswerView,
  botRequestAnswerRef,
  botRequestSenderName
} from '../../../../../bots/bot-request-view'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import { awaitsAnswer } from '../../../../../bots/bot-request-policy'
import { passedOnRequestIds } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { readBotTurn } from './bot-recipient'
import { botRequestRecord } from './bot-request-record'

/** The payload a reply to a request carries: what the sender does with the answer. */
export function botAnswerPayload(
  db: OrchestrationDb,
  original: MessageRow,
  shownInRoom = false
): string | undefined {
  const answer = resolveBotAnswer(db, original, shownInRoom)
  return answer
    ? JSON.stringify({
        requestId: answer.requestId,
        botAnswer: answer.view,
        ...(answer.passive ? { passive: true } : {})
      })
    : undefined
}

/** The answer a reply to a request is, recorded once; empty for a reply to other mail. */
export function botAnswerOf(
  db: OrchestrationDb,
  original: MessageRow,
  shownInRoom = false
): { botAnswer?: { requestId: string; view: Record<string, string> } } {
  const answer = resolveBotAnswer(db, original, shownInRoom)
  return answer ? { botAnswer: { requestId: answer.requestId, view: answer.view } } : {}
}

function resolveBotAnswer(
  db: OrchestrationDb,
  original: MessageRow,
  shownInRoom = false
): { requestId: string; view: Record<string, string>; passive: boolean } | undefined {
  const record = botRequestRecord(db, original.id)
  if (!record) {
    return undefined
  }
  // A reply would wake the sender, who expects nothing back, and could start two bots replying in turn.
  if (!awaitsAnswer(record.purpose)) {
    throw new OrchestrationError(
      'invalid_argument',
      `That was status from ${botRequestSenderName(record, original.from_handle)}, for your information, so there is nothing to answer and nothing was sent.`
    )
  }
  const answer = db.recordBotAnswer(original.id)
  // A group room's request is answered once, as its room shows it.
  if (!answer && record.group) {
    throw new OrchestrationError(
      'already_answered',
      "You already answered that request, so send new mail if there's more to say."
    )
  }
  // Settle any open same-agent pass-on mail so the other chat's turn end never sends a false fallback.
  if (record.purpose === 'question') {
    for (const passedId of passedOnRequestIds(db, original.id)) {
      db.recordBotAnswer(passedId)
    }
  }
  // A later reply (the result after an acceptance) is an answer too: the asker reads it the same way,
  // and the card shows the newest. Only the first records the outcome.
  return {
    requestId: original.id,
    ...botAnswerView(record, answer?.posted ?? false, shownInRoom)
  }
}

/** The room turn a group member's answer to a request shows on, read before the reply is written;
 *  null outside a group room, or where the room cannot show it. Never fails the reply. */
export async function groupAnswerTurn(
  runtime: OrcaRuntimeService,
  original: MessageRow,
  callerSessionId: string | undefined,
  body: string
): Promise<string | null> {
  const record = botRequestRecord(runtime.getOrchestrationDb(), original.id)
  const group = record?.group
  if (!group || callerSessionId !== group.targetSessionId || !awaitsAnswer(record.purpose)) {
    return null
  }
  return loadBotSubsystems()
    .then((bots) => bots.runtimeBotGroups(runtime).answerTurn(callerSessionId, body))
    .catch((error: unknown) => {
      console.warn('[bot-groups] could not find the room turn for an answer', error)
      return null
    })
}

/** True when a reply's payload is the answer to this request. */
export function isBotAnswerTo(payload: string | null | undefined, requestId: string): boolean {
  if (!payload) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'botAnswer' in parsed &&
      'requestId' in parsed &&
      parsed.requestId === requestId
    )
  } catch {
    return false
  }
}

/** After a post: when it went where the request it answers was asked, the request is answered there. */
export async function noteBotRequestPost(
  runtime: OrcaRuntimeService,
  sessionId: string,
  ref: string | undefined
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const { turn } = await readBotTurn(runtime, db, sessionId)
  for (const requestId of turn.requestIds) {
    const record = botRequestRecord(db, requestId)
    const answerRef = record ? botRequestAnswerRef(record) : null
    // A message ref in the thread starts with the thread's ref.
    if (answerRef && ref && `${ref}:`.startsWith(`${answerRef}:`)) {
      db.recordBotRequestOutcome(requestId, 'posted')
    }
  }
}
