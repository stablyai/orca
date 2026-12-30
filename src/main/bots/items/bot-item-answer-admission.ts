// Standalone admission for Slack `item_answer` deliveries (zero chat turn started).
import type { Bot } from '#shared/bot-types'
import type { ConnectorItemAnswerDelivery } from '#shared/connector-item-ask-contract'
import type { ConnectorDeliveryResult } from '#shared/connectors/connector-cloud-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BotItemError } from './bot-item-error'
import {
  botItemLinkMatchesOrigin,
  botItemOriginMatches,
  formatBotItemAnswerText,
  resolveBotItemRuntimeHostId
} from './bot-item-answer-format'
import { resolveBotItemAskPressActor } from './bot-item-ask-press'
import {
  runtimeBotItemQuestionOrigin,
  type BotItemOriginRuntimeDeps
} from './bot-item-question-origin-runtime'
import { parseCanonicalSlackExternalId } from './bot-item-slack-origin'
import type { BotItemOwnerActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'
import * as bo from '../../telemetry/bot-outcomes'

export type BotItemAnswerDeps = {
  accountId: () => string | null
  hostId: () => Promise<string | null> | string | null
  bot: (
    botId: string
  ) =>
    | (Pick<Bot, 'paused' | 'members' | 'shares' | 'slack' | 'slackApps'> &
        Partial<Pick<Bot, 'notifications'>>)
    | undefined
  linkOfChat: BotItemOriginRuntimeDeps['linkOfChat']
  get: BotItemsRemote['get']
  itemSlackOrigin: BotItemsRemote['itemSlackOrigin']
  events: BotItemsRemote['events']
  ownerCommentByRequest: BotItemsRemote['ownerCommentByRequest']
  ownerComment: BotItemsRemote['ownerComment']
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId'>[]) => void
  sendOwedMail: () => void
  now?: () => number
}

/** Admits a standalone `item_answer` delivery directly into `ownerComment`, with zero chat turn. */
export const handleBotItemAnswerDelivery = (
  deps: BotItemAnswerDeps,
  delivery: ConnectorItemAnswerDelivery
): Promise<ConnectorDeliveryResult> =>
  bo.runSlackAnswerWithTelemetry(delivery.deliveryId, (s) => admitAnswer(deps, delivery, s), true)

async function admitAnswer(
  deps: BotItemAnswerDeps,
  delivery: ConnectorItemAnswerDelivery,
  errStage: bo.SlackAnswerErrorStage
): Promise<ConnectorDeliveryResult> {
  const place = parseCanonicalSlackExternalId(delivery.originConversation.externalId)
  if (!place) {
    return { outcome: 'refused', reason: 'invalid_origin' }
  }
  const accountId = deps.accountId()
  if (!accountId) {
    return { outcome: 'refused', reason: 'signed_out' }
  }
  const hostId = await deps.hostId()
  if (!hostId) {
    return { outcome: 'refused', reason: 'host_unavailable' }
  }
  const bot = deps.bot(delivery.botId)
  if (!bot) {
    return { outcome: 'refused', reason: 'bot_not_found' }
  }
  if (bot.paused) {
    return { outcome: 'refused', reason: 'bot_paused' }
  }
  const actor = resolveBotItemAskPressActor(delivery.actor, bot, place.teamId, accountId)
  if (!actor) {
    return { outcome: 'refused', reason: 'unauthorized_actor' }
  }
  const { externalId } = delivery.originConversation
  return await recordBotItemCardAnswer(
    deps,
    { ...delivery, accountId, hostId, externalId, actor },
    errStage
  )
}

export type BotItemCardAnswer = Pick<
  ConnectorItemAnswerDelivery,
  'deliveryId' | 'botId' | 'itemUid' | 'cycle' | 'askEventId' | 'answer'
> & {
  accountId: string
  hostId: string
  externalId: string
  actor: BotItemOwnerActor
}

/** Records an answer from a card of any app, against the item, its chat and its question as they are now. */
export async function recordBotItemCardAnswer(
  deps: BotItemAnswerDeps,
  delivery: BotItemCardAnswer,
  errStage?: bo.SlackAnswerErrorStage
): Promise<ConnectorDeliveryResult> {
  const { accountId, hostId, externalId, actor } = delivery
  const setStage = (reason: bo.SlackAnswerErrorStage['reason']) => {
    if (errStage) {
      errStage.reason = reason
    }
  }
  const item = await deps.get(delivery.itemUid)
  if (!item || item.ownerBotId !== delivery.botId) {
    return { outcome: 'refused', reason: 'item_not_found' }
  }
  const origin = await deps.itemSlackOrigin(item.uid)
  if (
    !botItemOriginMatches(origin, {
      accountId,
      hostId,
      botId: delivery.botId,
      rootChatId: item.chatId,
      externalId
    })
  ) {
    return { outcome: 'refused', reason: 'origin_mismatch' }
  }
  const link = await deps.linkOfChat(delivery.botId, origin.rootChatId)
  if (!botItemLinkMatchesOrigin(link, origin)) {
    return { outcome: 'refused', reason: 'origin_unlinked' }
  }
  // Check duplicate receipts before stale-state rejection so retries after commit stay idempotent.
  const recorded = await deps.ownerCommentByRequest(item.uid, delivery.deliveryId)
  if (recorded !== null) {
    setStage('done')
    deps.sendOwedMail()
    return { outcome: 'accepted' }
  }
  const [questionEvent] = await deps.events(item.uid, delivery.askEventId - 1, 1)
  if (
    !questionEvent ||
    questionEvent.id !== delivery.askEventId ||
    questionEvent.kind !== 'commented' ||
    questionEvent.actor.kind !== 'bot' ||
    questionEvent.actor.botId !== origin.botId ||
    questionEvent.actor.chatId !== origin.rootChatId ||
    questionEvent.data.suppressSlackOriginCard === true
  ) {
    return { outcome: 'refused', reason: 'stale_question' }
  }
  const commentText = formatBotItemAnswerText(questionEvent.data, delivery.answer)
  if (commentText === null) {
    return { outcome: 'refused', reason: 'invalid_answer' }
  }
  setStage('answer_write_failed')
  let outcome: Awaited<ReturnType<BotItemAnswerDeps['ownerComment']>>
  try {
    outcome = await deps.ownerComment(
      item.uid,
      commentText,
      actor,
      [],
      (deps.now ?? Date.now)(),
      delivery.deliveryId,
      delivery.askEventId,
      false,
      [],
      [],
      {
        accountId,
        hostId,
        botId: origin.botId,
        rootChatId: origin.rootChatId,
        externalId: origin.externalId,
        cycle: delivery.cycle,
        askEventId: delivery.askEventId
      }
    )
  } catch (error) {
    if (error instanceof BotItemError) {
      if (error.code === 'item_closed' || error.code === 'item_changed') {
        return { outcome: 'refused', reason: 'stale_question' }
      }
      if (error.code === 'not_found') {
        return { outcome: 'refused', reason: 'item_not_found' }
      }
      if (error.code === 'invalid_argument') {
        return { outcome: 'refused', reason: 'invalid_answer' }
      }
    }
    throw error
  }
  setStage('done')
  if (errStage && !outcome?.unchanged) {
    bo.reportSlackQuestionCardAnswered()
  }
  deps.changed([item])
  deps.sendOwedMail()
  return { outcome: 'accepted' }
}

export function runtimeBotItemAnswerDeps(runtime: OrcaRuntimeService): BotItemAnswerDeps {
  const origin = runtimeBotItemQuestionOrigin(runtime)
  const store = runtime.parts.bots.botItems.store()
  return {
    accountId: () => runtime.parts.bots.getConnectorCloud()?.signedInAccount() ?? null,
    hostId: resolveBotItemRuntimeHostId,
    bot: (botId) => runtime.parts.bots.records.list().find((entry) => entry.id === botId),
    linkOfChat: origin.linkOfChat,
    get: (uid) => store.get(uid),
    itemSlackOrigin: (uid) => store.itemSlackOrigin(uid),
    events: (uid, afterId, limit) => store.events(uid, afterId, limit),
    ownerCommentByRequest: (uid, requestId) => store.ownerCommentByRequest(uid, requestId),
    ownerComment: async (...args) => {
      const outcome = await store.ownerComment(...args)
      if (outcome.eventId !== null && !outcome.unchanged) {
        const db =
          runtime.parts.orchestration.getExistingOrchestrationDb?.() ??
          runtime.parts.orchestration.getOrchestrationDb?.()
        db?.delegatedQuestions?.recordOwnerAnswer(args[0], args[1])
      }
      return outcome
    },
    changed: (items) => runtime.parts.bots.botItems.changed(items),
    sendOwedMail: () => {
      void runtime.parts.bots.botItems
        .sendOwedMail()
        .catch((error: unknown) => console.warn('[bots] items: mailing a comment failed', error))
    }
  }
}
