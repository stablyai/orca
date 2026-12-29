// An owner's press on a card, told to the agent as a hidden card answer: it queues behind a running
// turn and draws as nothing, where a typed one could steer that turn under the owner's name.
import {
  BOT_OFFER_DISMISS_ANSWER,
  BotOfferAnswerParams
} from '#shared/bots/requests/bot-offer-answers'
import { CONNECTOR_OFFER_NAMES } from '#shared/bots/connectors/bot-connector-offer-sources'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { ownerOnly } from '../access/caller-gates'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

/** Sends `line` as a card answer into `sessionId`, which must be one of the bot's chats, or into its Chat. */
export async function tellBotCardAnswer(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string | undefined,
  line: string
): Promise<{ sent: boolean }> {
  if (sessionId) {
    // The host may have restarted since the card drew; an absent one would read every chat as no bot's.
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
    if (botOfSession(runtime.parts.bots.records, sessionId)?.id !== botId) {
      throw new InvalidArgumentError("That chat isn't one of this bot's.")
    }
  }
  // Until the host's send starts nothing reached the chat, so `sent: false` lets the card be pressed again
  // (such as a chat record it can't write); a failure after that may have, and keeps the card answered.
  let sending = false
  try {
    const { outcome } = await runtimeBotChats(runtime).sendCardAnswer(
      botId,
      sessionId,
      line,
      () => {
        sending = true
      }
    )
    return { sent: outcome.kind !== 'refused' }
  } catch (error) {
    if (sending) {
      throw error
    }
    console.warn('[bots] card answer not sent:', error)
    return { sent: false }
  }
}

export const BOT_OFFER_ANSWER_METHOD = defineMethod({
  name: 'bots.offer.answer',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotOfferAnswerParams,
  handler: async ({ botId, sessionId, text, dismissedConnector }, context) => {
    ownerOnly(context, 'Only your owner answers offer cards, in Orca.')
    if (context.callerScope?.kind === 'bot-share') {
      if (text !== BOT_OFFER_DISMISS_ANSWER) {
        throw new InvalidArgumentError('Only the owner can accept offer cards.')
      }
      if (!sessionId) {
        throw new InvalidArgumentError('Missing chat session.')
      }
    }
    context.runtime.parts.bots.records.assertEnabled()
    // Keep the shared-bot check on the literal answer. Only the host supplies the extra words.
    const line =
      text === BOT_OFFER_DISMISS_ANSWER && dismissedConnector
        ? `The user dismissed the ${CONNECTOR_OFFER_NAMES[dismissedConnector]} connection offer.`
        : text
    return tellBotCardAnswer(context.runtime, botId, sessionId, line)
  }
})
