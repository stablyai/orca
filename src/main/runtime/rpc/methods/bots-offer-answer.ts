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
  type BotOfferTold,
  type BotOfferTurn
} from '../../../../shared/bots/bot-offer-answers'
import {
  OFFER_CARD_STILL_ANSWERING,
  offerAnswerKey,
  type BotOfferAnswerOperation,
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
type Told = NonNullable<BotOfferAnswerOperation['told']>
type CardLine = {
  /** The chat the card sits in; the bot's Chat when absent. */
  sessionId?: string
  compose: (current: BotOfferAnswer | undefined) => Promise<string | null>
  /** Tells the bot under `operationId`, into `told.sessionId` or else the bot's Chat, which it hands `pin`
   *  to save and then writes back to `told`, before sending; the same id again replays an admitted turn. */
  tell: (
    told: Told,
    operationId: string,
    pin?: (told: Told) => Promise<void>
  ) => Promise<BotOfferTold>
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
    delete answer?.turn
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

/** Saves, or with no `turn` drops, the turn a card's answer is being told under, before it is told, so a
 *  restart still finds the turn to replay. */
async function saveCardTurn(
  runtime: OrcaRuntimeService,
  botId: string,
  cardId: string,
  turn?: BotOfferTurn
): Promise<void> {
  await runtime.bots.update(botId, (current) => {
    const stored = current.offerAnswers?.find((entry) => entry.cardId === cardId)
    if (!turn && !stored?.turn) {
      return {}
    }
    const offerAnswers = withBotOfferAnswer(current.offerAnswers, { cardId })
    const answer = offerAnswers.at(-1)
    if (answer && turn) {
      answer.turn = turn
    } else {
      delete answer?.turn
    }
    return { offerAnswerConfirmation: { cardId, answers: offerAnswers } }
  })
}

/** The turn kept for a card: this host's, or one a host before a restart saved on the card. */
function retainedTurn(
  operations: Map<string, BotOfferAnswerOperation>,
  key: string,
  botId: string,
  current: BotOfferAnswer | undefined
): BotOfferAnswerOperation | undefined {
  const kept = operations.get(key)
  if (kept || !current?.turn) {
    return kept
  }
  const { operationId, ...told } = current.turn
  return { botId, operationId, told }
}

function confirmCardAnswer(
  runtime: OrcaRuntimeService,
  botId: string,
  card: CardAnswer,
  { sessionId, compose, tell }: CardLine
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
    const stored = () =>
      runtime.bots
        .list()
        .find((entry) => entry.id === botId)
        ?.offerAnswers?.find((entry) => entry.cardId === selection.cardId)
    const earlier = retainedTurn(operations, key, botId, stored())
    // A turn for another action (or for no Google action) may have been admitted: finish it under its own
    // receipt first, so this answer neither borrows its line nor files its receipt against that choice.
    if (earlier?.told && earlier.told.googleAction?.id !== googleActionId) {
      const heard = earlier.told
      operations.set(key, earlier)
      const told = await tell(heard, earlier.operationId, (chosen) =>
        saveCardTurn(runtime, botId, selection.cardId, {
          operationId: earlier.operationId,
          ...chosen
        })
      )
      if (told.sent) {
        const write = { botId, googleAction: heard.googleAction, selection: heard.selection }
        pending.set(key, write)
        operations.delete(key)
        await saveCardAnswer(runtime, write)
        pending.delete(key)
      } else {
        await saveCardTurn(runtime, botId, selection.cardId)
        operations.delete(key)
      }
    }
    const current = stored()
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

    // Kept through a failed or lost send, and saved on the card through a restart, so the retry replays
    // the turn the host may have admitted. Set before any await, so an older client's claim on this card
    // is refused from here on.
    const retained = retainedTurn(operations, key, botId, current)
    const operationId = retained?.operationId ?? mintAgentSessionOperationId(Date.now())
    operations.set(key, retained ?? { botId, operationId })
    let line = retained?.told
    if (!line) {
      try {
        const text = await compose(current)
        if (text !== null) {
          line = { text, selection, googleAction, ...(sessionId ? { sessionId } : {}) }
          // A turn for the bot's Chat is saved once that Chat is chosen, still before it is told.
          if (sessionId) {
            await saveCardTurn(runtime, botId, selection.cardId, { operationId, ...line })
          }
        }
      } catch (error) {
        operations.delete(key)
        throw error
      }
    }
    let told: BotOfferTold | null = null
    if (line) {
      operations.set(key, { botId, operationId, told: line })
      // The bot's Chat is recorded on the saved turn before the turn can be admitted there.
      told = await tell(line, operationId, (chosen) =>
        saveCardTurn(runtime, botId, selection.cardId, { operationId, ...chosen })
      )
    }
    if (told && !told.sent) {
      await saveCardTurn(runtime, botId, selection.cardId)
      operations.delete(key)
      return { sent: false }
    }
    if (!told) {
      operations.delete(key)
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
  const tell = async <T extends Pick<Told, 'text' | 'sessionId'>>(
    told: T,
    operationId?: string,
    pin?: (told: T) => Promise<void>
  ): Promise<BotOfferTold> => {
    const chats = runtimeBotChats(runtime)
    const run = operationId ? { messageId: operationId } : undefined
    // A replay goes into the chat the turn first went to, even after the bot's Chat was replaced.
    const into = told.sessionId
    const { outcome } = into
      ? await chats.sendToSession(botId, into, told.text, run, 'card-answer')
      : await chats.sendToChat(botId, told.text, 'card-answer', run, async (chosen) => {
          // Kept only once saved: a kept turn that names its chat is always on the card, so its retry,
          // which skips this, never sends a turn a restart would forget.
          await pin?.({ ...told, sessionId: chosen })
          told.sessionId = chosen
        })
    return { sent: outcome.kind !== 'refused' }
  }
  if (card) {
    return confirmCardAnswer(runtime, botId, card, { sessionId, compose, tell })
  }
  const text = await compose()
  return text === null ? { sent: true } : tell({ text, sessionId })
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
