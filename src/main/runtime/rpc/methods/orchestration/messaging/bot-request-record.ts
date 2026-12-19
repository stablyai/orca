// The record this host wrote beside a bot request when it admitted it.
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { botRequestView, type BotRequestRecord } from '../../../../../bots/bot-request-view'
import { heldChatSentNext, type HeldChat } from '../../../../../bots/bot-held-chat-request'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotRequestActsFor } from '../../../../../bots/bot-request-asker'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'
import type { ActingMail, ActingSender } from './bot-recipient'
import type { SendBotRequestArgs } from './bot-request-send-args'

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
  bot: Pick<Bot, 'id' | 'name'> | null,
  paired: ActingMail['pairedSender']
): Pick<BotRequestRecord, 'fromBotId' | 'fromBotName' | 'fromPairedComputer' | 'cardless'> {
  if (paired) {
    return {
      fromBotId: null,
      fromBotName: paired.botName,
      fromPairedComputer: paired.computer,
      ...(paired.cardless ? { cardless: true } : {})
    }
  }
  return {
    fromBotId: bot?.id ?? null,
    fromBotName: bot?.name ?? null
  }
}

/** Builds a bot request's mail payload, flagging same-bot question handoffs and explicit local passive status. */
export function buildBotRequestMailPayload(
  db: OrchestrationDb,
  record: BotRequestRecord,
  messageId: string,
  args: SendBotRequestArgs
): { payload: string; questionLinked: boolean; passive: boolean } {
  const { from, params, images, explicitStatus, pairedSender, pairedDevice, teammate } = args
  const questionLinked =
    record.fromBotId !== null &&
    record.fromBotId === record.toBotId &&
    record.purpose === 'handoff' &&
    record.answersRequest !== undefined &&
    db.getBotRequest(record.answersRequest)?.purpose === 'question'
  const passive =
    explicitStatus === true &&
    record.purpose === 'status' &&
    !record.group &&
    (params.priority ?? 'normal') === 'normal' &&
    !params.threadId &&
    !pairedSender &&
    !pairedDevice &&
    !teammate &&
    !from.startsWith('orca:')
  const botRequest = botRequestView(record, messageId, from, questionLinked)
  if (passive) {
    botRequest.next = 'Use it in your own work if it bears on it; there is nothing to answer.'
  }
  const payload = JSON.stringify({
    botRequest,
    ...(passive ? { passive: true } : {}),
    ...(images?.length ? { images } : {})
  })
  return { questionLinked, passive, payload }
}

/** Sender receipt copy: passive status notes next-turn delivery unless a failed turn holds the chat. */
export const botRequestReceiptNext = (
  record: BotRequestRecord,
  held: HeldChat | null | undefined,
  questionLinked: boolean,
  passive: boolean
) =>
  passive && !held
    ? `${record.toBotName} reads this on its next turn (nothing comes back; use --type question or --type handoff if ${record.toBotName} must act).`
    : heldChatSentNext(record, held, questionLinked)
