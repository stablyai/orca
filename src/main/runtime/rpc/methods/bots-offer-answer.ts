// An owner's press on a card, told to the agent as a hidden card answer: it queues behind a running
// turn and draws as nothing, where a typed one could steer that turn under the owner's name.
import type { Bot } from '../../../../shared/bot-types'
import {
  BotOfferAnswerParams,
  isBotOfferAlreadyAnsweredError,
  type BotOfferAnswer,
  type BotOfferAnswerClaim,
  type BotOfferAnswerUpdate
} from '../../../../shared/bots/bot-offer-answers'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../core'
import { ownerOnly } from './bots-caller-gates'

function sameSentChoice(a: BotOfferAnswer['sent'], b: BotOfferAnswer['sent']): boolean {
  const chosenA = a?.chosen
  const chosenB = b?.chosen
  return (
    chosenA !== undefined &&
    chosenB !== undefined &&
    chosenA.length === chosenB.length &&
    chosenA.every((value, index) => value === chosenB[index])
  )
}

async function assertSessionBelongsToBot(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string | undefined
): Promise<void> {
  if (!sessionId) {
    return
  }
  // The host may have restarted since the card drew; an absent one would read every chat as no bot's.
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  if (botOfSession(runtime.bots, sessionId)?.id !== botId) {
    throw new InvalidArgumentError("That chat isn't one of this bot's.")
  }
}

async function sendBotCardAnswer(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string | undefined,
  line: string
): Promise<{ sent: boolean }> {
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

/** Sends `line` as a card answer into `sessionId`, which must be one of the bot's chats, or into its Chat. */
export async function tellBotCardAnswer(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string | undefined,
  line: string
): Promise<{ sent: boolean }> {
  await assertSessionBelongsToBot(runtime, botId, sessionId)
  return sendBotCardAnswer(runtime, botId, sessionId, line)
}

/** Claims `offerAnswer` and sends `line` in one host step, releasing the claim in-process if the send
 *  fails before reaching the chat so a lost RPC reply never leaves a claim with zero delivery. */
async function claimAndTellBotCardAnswer(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string | undefined,
  line: string,
  offerAnswer: BotOfferAnswerClaim
): Promise<{ sent: boolean; alreadyAnswered?: true; bot?: Bot }> {
  await assertSessionBelongsToBot(runtime, botId, sessionId)
  let previousSent: BotOfferAnswer['sent']
  let claimedBot: Bot
  try {
    claimedBot = await runtime.bots.update(botId, (current) => {
      previousSent = current.offerAnswers?.find(
        (entry) => entry.cardId === offerAnswer.cardId
      )?.sent
      return { offerAnswer }
    })
  } catch (error) {
    if (isBotOfferAlreadyAnsweredError(error)) {
      const current = runtime.bots.list().find((entry) => entry.id === botId)
      return { sent: false, alreadyAnswered: true, ...(current ? { bot: current } : {}) }
    }
    throw error
  }
  const { sent } = await sendBotCardAnswer(runtime, botId, sessionId, line)
  if (!sent) {
    const rollback: BotOfferAnswerUpdate = offerAnswer.claim
      ? { cardId: offerAnswer.cardId, release: offerAnswer.sent ? 'sent' : 'dismissed' }
      : previousSent
        ? { cardId: offerAnswer.cardId, sent: previousSent }
        : { cardId: offerAnswer.cardId, release: 'sent' }
    const releasedBot = await runtime.bots
      .update(botId, (current) => {
        if (!offerAnswer.claim) {
          const existing = current.offerAnswers?.find(
            (entry) => entry.cardId === offerAnswer.cardId
          )
          if (existing && !sameSentChoice(existing.sent, offerAnswer.sent)) {
            return null
          }
        }
        return { offerAnswer: rollback }
      })
      .catch(() => undefined)
    return { sent: false, ...(releasedBot ? { bot: releasedBot } : {}) }
  }
  return { sent: true, bot: claimedBot }
}

export const BOT_OFFER_ANSWER_METHOD = defineMethod({
  name: 'bots.offer.answer',
  permission: 'workspace',
  params: BotOfferAnswerParams,
  handler: async ({ botId, sessionId, text, offerAnswer }, context) => {
    ownerOnly(context, 'Only your owner answers offer cards, in Orca.')
    context.runtime.bots.assertEnabled()
    return offerAnswer
      ? claimAndTellBotCardAnswer(context.runtime, botId, sessionId, text, offerAnswer)
      : tellBotCardAnswer(context.runtime, botId, sessionId, text)
  }
})
