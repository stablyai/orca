/** Recording a bot's reply or external thread post as the answer to a request. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botAnswerStaysInOrca, botAnswerView } from '../../../../../bots/requests/bot-answer-view'
import {
  botRequestAnswerRef,
  botRequestSenderName
} from '../../../../../bots/requests/bot-request-view'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import type { GroupAnswerTurn } from '../../../../../bots/groups/bot-group-peer-answer'
import { awaitsAnswer } from '../../../../../bots/requests/bot-request-policy'
import { passedOnRequestIds } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { readBotTurn } from './bot-recipient'
import { botRequestRecord } from './bot-request-record'

export const BOT_ANSWER_CORRECTION = 'This answer supersedes the earlier notice about this request.'

/** The payload a reply to a request carries: what the sender does with the answer. */
export function botAnswerPayload(
  db: OrchestrationDb,
  original: MessageRow,
  shownInRoom = false,
  mailbox?: { to: string; runId?: string }
): string | undefined {
  const { botAnswer, staysInOrca } = botAnswerOf(db, original, shownInRoom, mailbox)
  return botAnswer ? botAnswerMailPayload({ ...botAnswer, staysInOrca }) : undefined
}

/** An answer's mail payload. `answerStaysInOrca` says the reader's final message carries it to no
 *  one; mail without it (a paired computer's, an older build's) keeps the reader's reply check. */
export function botAnswerMailPayload(answer: {
  requestId: string
  view: Record<string, string>
  staysInOrca: boolean
}): string {
  return JSON.stringify({
    requestId: answer.requestId,
    botAnswer: answer.view,
    ...(answer.staysInOrca ? { answerStaysInOrca: true } : {})
  })
}

/** The answer a reply to a request is, recorded once; empty for a reply to other mail. */
export function botAnswerOf(
  db: OrchestrationDb,
  original: MessageRow,
  shownInRoom = false,
  mailbox?: { to: string; runId?: string }
): { botAnswer?: { requestId: string; view: Record<string, string> }; staysInOrca: boolean } {
  const record = botRequestRecord(db, original.id)
  if (!record) {
    return { staysInOrca: false }
  }
  // A reply would wake the sender, who expects nothing back, and could start two bots replying in turn.
  if (!awaitsAnswer(record.purpose)) {
    throw new OrchestrationError(
      'invalid_argument',
      `That was status from ${botRequestSenderName(record, original.from_handle)}, for your information, so there is nothing to answer and nothing was sent.`
    )
  }
  const answer = db.botRequestOutcomes.recordBotAnswer(original.id, mailbox)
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
      db.botRequestOutcomes.recordBotAnswer(passedId)
    }
  }
  // A later reply (the result after an acceptance) is an answer too: the asker reads it the same way,
  // and the card shows the newest. Only the first records the outcome.
  const posted = answer?.posted ?? false
  const view = botAnswerView(record, posted, shownInRoom)
  if (answer?.supersededNotice) {
    view.correction = BOT_ANSWER_CORRECTION
  }
  return {
    botAnswer: { requestId: original.id, view },
    staysInOrca: botAnswerStaysInOrca(record, posted, shownInRoom)
  }
}

/** The room turn a group member's answer to a request shows on, read before the reply is written;
 *  null outside a group room, or where the room cannot show it. Never fails the reply. */
export async function groupAnswerTurn(
  runtime: OrcaRuntimeService,
  original: MessageRow,
  callerSessionId: string | undefined,
  body: string
): Promise<GroupAnswerTurn | null> {
  const record = botRequestRecord(runtime.parts.orchestration.getOrchestrationDb(), original.id)
  const group = record?.group
  if (!group || callerSessionId !== group.targetSessionId || !awaitsAnswer(record.purpose)) {
    return null
  }
  return loadBotSubsystems()
    .then((bots) => bots.runtimeBotGroups(runtime).answerTurn(callerSessionId, body))
    .then((turn) => turn && { ...turn, askerBotId: record.fromBotId })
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { turn } = await readBotTurn(runtime, db, sessionId)
  for (const requestId of turn.requestIds) {
    const record = botRequestRecord(db, requestId)
    const answerRef = record ? botRequestAnswerRef(record) : null
    // A message ref in the thread starts with the thread's ref.
    if (answerRef && ref && `${ref}:`.startsWith(`${answerRef}:`)) {
      db.botRequestOutcomes.recordBotRequestOutcome(requestId, 'posted')
    }
  }
}
