// An owner's press on a card, told to the agent as a hidden card answer: it queues behind a running
// turn and draws as nothing, where a typed one could steer that turn under the owner's name.
import {
  BotOfferAnswerParams,
  GOOGLE_OFFER_CLOCK_SKEW_MS,
  GOOGLE_OFFER_REPLAY_WINDOW_MS,
  MAX_GOOGLE_OFFER_ACTIONS,
  googleOfferActionTime,
  withBotOfferAnswer,
  type BotOfferAnswer,
  type BotOfferSelection,
  type BotOfferTold
} from '../../../../shared/bots/bot-offer-answers'
import {
  OFFER_CARD_STILL_ANSWERING,
  offerAnswerKey,
  type PendingBotOfferAnswer
} from '../../../bots/bot-offer-answer-writes'
import { mintAgentSessionOperationId } from '../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../core'
import { ownerOnly } from './bots-caller-gates'

type CardAnswer = { selection: BotOfferSelection; googleActionId?: string }
/** The line to tell the bot, or null when the answer needs no announcement. A function runs only for an
 *  answer with nothing told yet, so its checks (such as the account still being connected) always run. */
type AnswerText = string | ((current?: BotOfferAnswer) => Promise<string | null>)
type CardLine = {
  compose: (current: BotOfferAnswer | undefined) => Promise<string | null>
  /** Tells the bot under `operationId`; the same id again replays an admitted turn. */
  tell: (text: string, operationId: string) => Promise<BotOfferTold>
}

const queuesByRuntime = new WeakMap<OrcaRuntimeService, Map<string, Promise<void>>>()

function answerQueues(runtime: OrcaRuntimeService): Map<string, Promise<void>> {
  let queues = queuesByRuntime.get(runtime)
  if (!queues) {
    queues = new Map()
    queuesByRuntime.set(runtime, queues)
  }
  return queues
}

function recentGoogleActions(answer: BotOfferAnswer | undefined, cutoff: number): string[] {
  return answer?.googleActionIds?.filter((id) => googleOfferActionTime(id) >= cutoff) ?? []
}

function googleReplayCutoff(answer: BotOfferAnswer | undefined, now: number): number {
  return Math.max(answer?.googleReplayCutoff ?? 0, now - GOOGLE_OFFER_REPLAY_WINDOW_MS)
}

function googleActionReplay(
  actionId: string,
  answer: BotOfferAnswer | undefined,
  now: number,
  cutoff: number
): boolean {
  const issuedAt = googleOfferActionTime(actionId)
  if (issuedAt < cutoff) {
    throw new InvalidArgumentError('This Google card answer expired. Sign in again to continue.')
  }
  const retained = recentGoogleActions(answer, cutoff)
  // A recorded action replays its stored answer even after the host's clock stepped back.
  if (retained.includes(actionId)) {
    return true
  }
  if (issuedAt > now + GOOGLE_OFFER_CLOCK_SKEW_MS) {
    throw new InvalidArgumentError("This Google card answer is ahead of the host's clock.")
  }
  // An unexpired receipt must never be discarded to make room for a new action.
  if (retained.length >= MAX_GOOGLE_OFFER_ACTIONS) {
    throw new InvalidArgumentError('This card has too many recent Google answers. Try again later.')
  }
  return false
}

/** `told`: this request told the bot; a saved answer it didn't tell is reported as not sent. */
async function saveCardAnswer(
  runtime: OrcaRuntimeService,
  { botId, selection, googleAction }: PendingBotOfferAnswer,
  told = false
): Promise<BotOfferTold> {
  const { cardId } = selection
  const bot = await runtime.bots.update(botId, (current) => {
    const offerAnswers = withBotOfferAnswer(current.offerAnswers, selection)
    const answer = offerAnswers.at(-1)
    if (answer && googleAction) {
      // A clock rollback after chat admission must not revive receipts excluded by the capacity check.
      const cutoff = Math.max(googleAction.admissionCutoff, googleReplayCutoff(answer, Date.now()))
      const retained = recentGoogleActions(answer, cutoff)
      if (googleOfferActionTime(googleAction.id) >= cutoff && !retained.includes(googleAction.id)) {
        retained.push(googleAction.id)
      }
      answer.googleActionIds = retained
      answer.googleReplayCutoff = cutoff
    }
    return { offerAnswerConfirmation: { cardId, answers: offerAnswers } }
  })
  return { sent: told, answer: bot.offerAnswers?.find((entry) => entry.cardId === cardId) }
}

function confirmCardAnswer(
  runtime: OrcaRuntimeService,
  botId: string,
  card: CardAnswer,
  { compose, tell }: CardLine
): Promise<BotOfferTold> {
  const { selection, googleActionId } = card
  const key = offerAnswerKey(botId, selection.cardId)
  const writes = runtime.bots.offerAnswerWrites
  const { pending, operations } = writes
  return runKeyedSerializedOperation(answerQueues(runtime), key, async () => {
    // A failed profile write can be retried without sending the already admitted turn again.
    const unsaved = pending.get(key)
    if (unsaved) {
      await saveCardAnswer(runtime, unsaved)
      pending.delete(key)
    }

    if (writes.claimInFlight(key)) {
      // An older client claimed the card and hasn't said whether the bot took it.
      throw new InvalidArgumentError(OFFER_CARD_STILL_ANSWERING)
    }
    const earlier = operations.get(key)
    const earlierAction = earlier?.told?.googleAction
    if (earlier?.told && earlierAction && earlierAction.id !== googleActionId) {
      // Another Google action's turn may have been admitted: finish it under its own receipt first, so
      // this action neither borrows its line nor files its receipt against that choice.
      const told = await tell(earlier.told.text, earlier.operationId)
      operations.delete(key)
      if (told.sent) {
        const write = { botId, googleAction: earlierAction, selection: earlier.told.selection }
        pending.set(key, write)
        await saveCardAnswer(runtime, write)
        pending.delete(key)
      }
    }
    const bot = runtime.bots.list().find((entry) => entry.id === botId)
    const current = bot?.offerAnswers?.find((entry) => entry.cardId === selection.cardId)
    let googleAction: PendingBotOfferAnswer['googleAction']
    if (googleActionId) {
      const now = Date.now()
      const admissionCutoff = googleReplayCutoff(current, now)
      if (googleActionReplay(googleActionId, current, now, admissionCutoff)) {
        return { sent: false, answer: current }
      }
      googleAction = { id: googleActionId, admissionCutoff }
    } else if (current?.sent || ('dismissed' in selection && current?.dismissed)) {
      // Not proof the bot heard it: an older client's claim can stand without a send.
      return { sent: false, answer: current }
    }

    // Kept through a failed or lost send, so the retry replays the turn the host may have admitted. Set
    // before any await, so an older client's claim on this card is refused from here on.
    const retained = operations.get(key)
    const operationId = retained?.operationId ?? mintAgentSessionOperationId(Date.now())
    operations.set(key, retained ?? { botId, operationId })
    let line = retained?.told
    if (!line) {
      let text: string | null
      try {
        text = await compose(current)
      } catch (error) {
        operations.delete(key)
        throw error
      }
      line = text === null ? undefined : { text, selection, googleAction }
    }
    let told: BotOfferTold | null = null
    if (line) {
      operations.set(key, { botId, operationId, told: line })
      told = await tell(line.text, operationId)
    }
    if (!told?.sent) {
      operations.delete(key)
    }
    if (told && !told.sent) {
      return { sent: false }
    }
    if (!runtime.bots.list().some((entry) => entry.id === botId)) {
      throw new Error('bot_not_found')
    }
    const write = {
      botId,
      // A replayed line keeps the action and admission cutoff it was first told under.
      googleAction: line ? line.googleAction : googleAction,
      selection: line ? line.selection : { cardId: selection.cardId }
    }
    pending.set(key, write)
    operations.delete(key)
    const confirmed = await saveCardAnswer(runtime, write, told?.sent === true)
    pending.delete(key)
    return confirmed
  })
}

/** Sends `line` as a card answer into `sessionId`, which must be one of the bot's chats, or into its Chat. */
export async function tellBotCardAnswer(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string | undefined,
  line: AnswerText,
  card?: CardAnswer
): Promise<BotOfferTold> {
  if (sessionId) {
    // The host may have restarted since the card drew; an absent one would read every chat as no bot's.
    await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
    if (botOfSession(runtime.bots, sessionId)?.id !== botId) {
      throw new InvalidArgumentError("That chat isn't one of this bot's.")
    }
  }
  const compose = async (current?: BotOfferAnswer): Promise<string | null> =>
    typeof line === 'string' ? line : line(current)
  const tell = async (text: string, operationId?: string): Promise<BotOfferTold> => {
    const chats = runtimeBotChats(runtime)
    const run = operationId ? { messageId: operationId } : undefined
    const { outcome } = sessionId
      ? await chats.sendToSession(botId, sessionId, text, run, 'card-answer')
      : await chats.sendToChat(botId, text, 'card-answer', run)
    return { sent: outcome.kind !== 'refused' }
  }
  if (card) {
    return confirmCardAnswer(runtime, botId, card, { compose, tell })
  }
  const text = await compose()
  return text === null ? { sent: true } : tell(text)
}

export const BOT_OFFER_ANSWER_METHOD = defineMethod({
  name: 'bots.offer.answer',
  permission: 'workspace',
  params: BotOfferAnswerParams,
  handler: async ({ botId, sessionId, text, answer }, context) => {
    ownerOnly(context, 'Only your owner answers offer cards, in Orca.')
    context.runtime.bots.assertEnabled()
    return tellBotCardAnswer(
      context.runtime,
      botId,
      sessionId,
      text,
      answer && { selection: answer }
    )
  }
})
