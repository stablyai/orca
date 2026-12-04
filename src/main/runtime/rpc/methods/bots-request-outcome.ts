// How a bot request named by a card in the chat that sent it has ended, and its answer, from Orca's record.
import { BotRequestOutcomeParams } from '../../../../shared/rpc-contract/bots-look-around-params'
import type { BotRequestCardReading } from '../../../../shared/bots/bot-request-card'
import type { BotRequestMailHostReading } from '../../../../shared/agent-session/view/messages/bot-request-mail'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { defineMethod, InvalidArgumentError } from '../core'
import { isBotAnswerTo } from './orchestration/messaging/bot-request-outcome'
import { readClientAskOutcome } from './orchestration/messaging/client-ask-card'

export const BOT_REQUEST_OUTCOME_METHOD = defineMethod({
  name: 'bots.request.outcome',
  permission: 'workspace',
  share: 'not-shared',
  params: BotRequestOutcomeParams,
  handler: ({ messageId, onClient }, context): BotRequestCardReading => {
    const db = context.runtime.getOrchestrationDb()
    // Any window showing the asking chat reads it: what it says is that chat's own mail.
    if (onClient) {
      return readClientAskOutcome(db, messageId)
    }
    // People's paired windows and phones read it as they read that chat; an agent over a device's pairing does not.
    if (context.caller?.kind === 'paired-device' && context.caller.agent) {
      throw new InvalidArgumentError('Bot requests are read in Orca.')
    }
    const botRequest = db.getBotRequest(messageId)
    const request = botRequest ? db.getMessageById(messageId) : undefined
    if (!botRequest || !request) {
      return { outcome: null, answer: null, mailIds: [], chatId: null, admitted: false }
    }
    const replies = db.getThreadMessagesFor(request.thread_id ?? request.id, request.from_handle)
    // The newest answer: an acceptance first, then the result, which the card shows once it lands.
    const answer = replies.findLast((reply) => isBotAnswerTo(reply.payload, messageId))
    return {
      outcome: db.getBotRequestOutcome(messageId),
      answer: answer?.body ?? null,
      // Only a bot's chat (from_bot_id set, see botRequestSender) folds the reply mail into the card; a
      // project chat keeps it as the rows its agent was woken by, so a late answer lands at the bottom.
      mailIds: botRequest.from_bot_id ? replies.map((reply) => reply.id) : [],
      // A request is mailed to the chat it runs in: the bot's Chat, a named one, or one made for it.
      chatId: parseOrcaSessionAddress(request.to_handle),
      // Orca wrote this message's notes and record as it admitted it; a chat it reached hides them.
      admitted: true
    }
  }
})

/** What Orca's record says of a request's message, as the reading below says it: for Find, which
 *  counts a request as the chat shows it. */
export function readBotRequestAdmission(
  db: Pick<OrchestrationDb, 'getBotRequest' | 'getMessageById'>,
  messageId: string
): BotRequestMailHostReading {
  const request = db.getBotRequest(messageId) ? db.getMessageById(messageId) : undefined
  return { admitted: request !== undefined, chatId: parseOrcaSessionAddress(request?.to_handle) }
}
