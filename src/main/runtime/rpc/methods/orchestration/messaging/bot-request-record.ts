// The record this host wrote beside a bot request when it admitted it.
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestRecord } from '../../../../../bots/bot-request-view'
import type { Bot } from '../../../../../../shared/bot-types'
import type { PairedSender } from '../../../../../../shared/orchestration/mailbox/paired-sender-name'
import type { BotRequestActsFor } from '../../../../../bots/bot-request-asker'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'
import type { ActingSender } from './bot-recipient'
import type { GroupPeerScope } from '../../../../../bots/bot-group-peer-requests'
import { requestAskersOf } from '../../../../../bots/bot-request-askers-of'

export function createBotRequestRecord(input: {
  acting: ActingSender
  target: Bot
  purpose: BotRequestRecord['purpose']
  depth: number
  groupScope: GroupPeerScope | null
  itemId?: string
  pairedSender?: PairedSender
  asked: Pick<BotRequestRecord, 'askedInConversation'>
  answers: Pick<BotRequestRecord, 'answersRequest'>
}): BotRequestRecord {
  const { acting, target, groupScope } = input
  return {
    ...(groupScope
      ? {
          group: {
            id: groupScope.group.id,
            rootRequestId: groupScope.rootRequestId,
            rootSequence: groupScope.rootSequence,
            sourceSessionId: groupScope.source.sessionId,
            targetSessionId: groupScope.target.sessionId
          }
        }
      : {}),
    ...(input.itemId ? { item: input.itemId } : {}),
    ...botRequestSender(acting.bot, input.pairedSender),
    ...(acting.worker ? { fromWorker: true } : {}),
    toBotId: target.id,
    toBotName: target.name,
    purpose: input.purpose,
    depth: input.depth,
    askers: requestAskersOf(acting.turn),
    askedBy: acting.turn.askedBy,
    request: groupScope?.originalHumanInstruction ?? acting.turn.request,
    conversation: acting.conversation,
    ...(acting.triggeredBy ? { triggeredBy: acting.triggeredBy } : {}),
    ...(acting.turn.origin ? { origin: acting.turn.origin } : {}),
    ...(acting.turn.originPlace ? { originPlace: acting.turn.originPlace } : {}),
    ...input.asked,
    ...input.answers
  }
}

/** The record this host wrote for a request; null for mail that isn't one. */
export function botRequestRecord(db: OrchestrationDb, messageId: string): BotRequestRecord | null {
  const request = db.getBotRequest(messageId)
  if (!request) {
    return null
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sendBotRequest writes this column, from a BotRequestRecord.
    return JSON.parse(request.record) as BotRequestRecord
  } catch {
    return null
  }
}

/** Whom a request acts for, and the event that started its chain, as this host recorded it; null
 *  when there is no readable record. Only a handoff passes on its place: a question's answer and
 *  status mail go back by mail, so no work they start owes that place a result. */
export function botRequestActsFor(
  db: OrchestrationDb,
  messageId: string
): BotRequestActsFor | null {
  const record = botRequestRecord(db, messageId)
  if (!record || !Array.isArray(record.askers)) {
    return null
  }
  return {
    askers: record.askers,
    ...(Array.isArray(record.askedBy) ? { askedBy: record.askedBy } : {}),
    ...(record.purpose === 'status' ? { wantsNothing: true as const } : {}),
    ...(record.origin ? { origin: record.origin } : {}),
    ...(record.originPlace && record.purpose === 'handoff'
      ? { originPlace: record.originPlace }
      : {})
  }
}

/** A chat's request sent while its conversation's turn ran: a thread ask passed on to another bot,
 *  whose answer finishes it there (conversation-ask-answer.ts reads it). A worker's is its own. */
export function askedInConversation(
  runtime: OrcaRuntimeService,
  acting: Pick<ActingSender, 'sessionId' | 'worker'>
): Pick<BotRequestRecord, 'askedInConversation'> {
  const { sessionId } = acting
  const asked =
    !acting.worker &&
    sessionId &&
    runtime.getExternalConversationSeam()?.conversationTurn(runtimeChatHost(runtime), sessionId)
  return asked ? { askedInConversation: sessionId } : {}
}

/** The request a send answers: the one `--thread-id` names, else the turn's first that wants an
 *  answer (not status). `delegates` is the open request the send is held for, only when unambiguous. */
export function answersRequest(
  db: OrchestrationDb,
  acting: Pick<ActingSender, 'worker' | 'turn'>,
  threadId?: string
): Pick<BotRequestRecord, 'answersRequest'> & { delegates?: string } {
  if (acting.worker) {
    return {}
  }
  const rows = db.db
    .prepare(
      `SELECT r.message_id AS id,
         EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = r.message_id) AS settled
       FROM bot_requests r
       WHERE r.message_id IN (SELECT value FROM json_each(?)) AND r.purpose <> 'status'`
    )
    .all(JSON.stringify(acting.turn.requestIds))
  const settled = new Map(rows.map((row) => [String(row.id), row.settled === 1]))
  const named = threadId !== undefined && settled.has(threadId) ? threadId : undefined
  const id = named ?? acting.turn.requestIds.find((requestId) => settled.has(requestId))
  if (!id) {
    return {}
  }
  const open = [...settled].filter(([, done]) => !done).map(([requestId]) => requestId)
  const delegates = named ? !settled.get(named) : open.length === 1 && open[0] === id
  return { answersRequest: id, ...(delegates ? { delegates: id } : {}) }
}

/** Who sent a request: this Orca's own bot, or a sender on a paired computer (either side of the
 *  pairing). That bot is no bot of this Orca's, so only its name is kept, beside its computer. */
export function botRequestSender(
  bot: Pick<Bot, 'id' | 'name'> | null,
  paired: PairedSender | undefined
): Pick<BotRequestRecord, 'fromBotId' | 'fromBotName' | 'fromPairedComputer'> {
  if (paired) {
    return { fromBotId: null, fromBotName: paired.botName, fromPairedComputer: paired.computer }
  }
  return {
    fromBotId: bot?.id ?? null,
    fromBotName: bot?.name ?? null
  }
}
