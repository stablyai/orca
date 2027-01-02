// How a bot request named by a card in the chat that sent it has ended, and its answer, from Orca's record.
import { BotRequestOutcomeParams } from '#shared/rpc-contract/bots-look-around-params'
import type { BotRequestCardReading } from '#shared/bots/requests/bot-request-card'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { isBotAnswerTo } from '../../orchestration/messaging/bot-request-outcome'
import { readBotRequestRecord } from '../../orchestration/messaging/bot-request-record'
import { readClientAskOutcome } from '../../orchestration/messaging/client-ask-card'

export const BOT_REQUEST_OUTCOME_METHOD = defineMethod({
  name: 'bots.request.outcome',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotRequestOutcomeParams,
  handler: ({ messageId, onClient }, context): BotRequestCardReading => {
    // People's paired windows and phones read it as they read that chat; an agent over a device's pairing does not.
    if (context.caller?.kind === 'paired-device' && context.caller.agent) {
      throw new InvalidArgumentError('Bot requests are read in Orca.')
    }
    const db = context.runtime.parts.orchestration.getOrchestrationDb()
    // Any window showing the asking chat reads it: what it says is that chat's own mail.
    if (onClient) {
      return readClientAskOutcome(db, messageId)
    }
    const botRequest = db.botRequests.getBotRequest(messageId)
    if (!botRequest) {
      return { outcome: null, answer: null, mailIds: [], chatId: null }
    }
    const outcome = db.botRequestOutcomes.getBotRequestOutcome(messageId)
    const request = db.inbox.getMessageById(messageId)
    // Retiring a Run or resetting messages deletes the mail but keeps the request and its outcome.
    if (!request) {
      return { outcome, answer: null, mailIds: [], chatId: null }
    }
    const replies = db.inbox.getThreadMessagesFor(
      request.thread_id ?? request.id,
      request.from_handle
    )
    // The newest answer: an acceptance first, then the result, which the card shows once it lands.
    const answer = replies.findLast((reply) => isBotAnswerTo(reply.payload, messageId))
    const progress =
      outcome === null && botRequest.purpose === 'handoff'
        ? readBotRequestRecord(botRequest.record)?.progress
        : undefined
    return {
      outcome,
      answer: answer?.body ?? null,
      ...(progress ? { progress } : {}),
      // Only a bot's chat (from_bot_id set, see botRequestSender) folds the reply mail into the card; a
      // project chat keeps it as the rows its agent was woken by, so a late answer lands at the bottom.
      mailIds: botRequest.from_bot_id ? replies.map((reply) => reply.id) : [],
      // A request is mailed to the chat it runs in: the bot's Chat, a named one, or one made for it.
      chatId: parseOrcaSessionAddress(request.to_handle),
      delivered: true
    }
  }
})
