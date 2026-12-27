// The record this host wrote beside a bot request when it admitted it.
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../../../../orchestration/db/messages/message-orca-provenance'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import type { BotRequestActsFor } from '../../../../../bots/access/bot-request-asker'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'
import type { ActingSender } from './bot-recipient'
import type { SendBotRequestArgs } from './bot-request-send-args'
import { offersReplyHint } from '../../../../../../shared/orchestration/mailbox/background-wake-sender'
import { isStablePaneId } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { selfNamedSenderName } from '../../../../../../shared/orchestration/mailbox/sender-address-name'

/** The record this host wrote for a request; null for mail that isn't one. */
export function botRequestRecord(db: OrchestrationDb, messageId: string): BotRequestRecord | null {
  const request = db.botRequests.getBotRequest(messageId)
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

const NO_REQUESTS: readonly string[] = []
const REQUEST_MAIL_SQL = `SELECT 'request' AS kind FROM bot_requests WHERE message_id = ?
  UNION ALL SELECT 'notice' FROM messages WHERE id = ? AND from_handle = ?
  LIMIT 1`

// No caller can send as the notice's sender, so its list is Orca's own.
const NOTICE_REQUESTS_SQL = `SELECT listed.value AS id FROM messages n
  CROSS JOIN json_each(n.payload, '$.incomingRequestIds') listed
  WHERE n.id = ? AND n.from_handle = ?`

/** The bot requests a mail stands for: a request itself, or those a replaced Home Chat's handover
 *  notice lists. All it lists, wherever they are now: a turn on the notice acts for their askers even
 *  once another Chat has them. */
export function requestIdsOfMail(db: OrchestrationDb, messageId: string): readonly string[] {
  const mail = db.db
    .prepare(REQUEST_MAIL_SQL)
    .get(messageId, messageId, BOT_SIDE_CHAT_NOTICE_SENDER)
  if (!mail) {
    return NO_REQUESTS
  }
  if (mail.kind === 'request') {
    return [messageId]
  }
  return db.db
    .prepare(NOTICE_REQUESTS_SQL)
    .all(messageId, BOT_SIDE_CHAT_NOTICE_SENDER)
    .flatMap(({ id }) => (typeof id === 'string' ? [id] : []))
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

/** The first request from another chat that the sending turn answers, when that request wants an answer
 *  (not status): what this request brings back is passed on there, not left on this chat's card. A
 *  worker's send is its own. */
export function answersRequest(
  db: OrchestrationDb,
  acting: Pick<ActingSender, 'worker' | 'turn'>
): Pick<BotRequestRecord, 'answersRequest'> {
  if (acting.worker) {
    return {}
  }
  // A turn can take several requests at once; status mail among them wants no answer.
  const id = acting.turn.requestIds.find((requestId) => {
    const purpose = botRequestRecord(db, requestId)?.purpose
    return purpose !== undefined && purpose !== 'status'
  })
  return id ? { answersRequest: id } : {}
}

/** Who sent a request: this Orca's own bot, or a sender on a paired computer (either side of the
 *  pairing). That bot is no bot of this Orca's, so only its name is kept, beside its computer. */
export function botRequestSender(
  { bot, sessionless }: Pick<ActingSender, 'bot' | 'sessionless'>,
  {
    from,
    pairedSender: paired,
    pairedDevice,
    params
  }: Pick<SendBotRequestArgs, 'from' | 'pairedSender' | 'pairedDevice' | 'params'>
): Pick<
  BotRequestRecord,
  | 'fromBotId'
  | 'fromBotName'
  | 'fromPairedComputer'
  | 'cardless'
  | 'fromLocalCommand'
  | 'answersKeptFor'
> {
  if (paired) {
    return {
      fromBotId: null,
      fromBotName: paired.botName,
      fromPairedComputer: paired.computer,
      ...(paired.cardless ? { cardless: true } : {})
    }
  }
  const selfNamed = sessionless && selfNamedSenderName(from) !== null
  // A bare UUID is a chat's own id, not a name a program gave itself.
  const readsByName =
    selfNamed &&
    params.type !== 'status' &&
    !isStablePaneId(from) &&
    offersReplyHint(from, params.type)
  return {
    fromBotId: bot?.id ?? null,
    fromBotName: bot?.name ?? null,
    ...(selfNamed && !pairedDevice ? { fromLocalCommand: true } : {}),
    ...(readsByName ? { answersKeptFor: from } : {})
  }
}
