// Bots DB worker SQLite guard for Slack item_answer and owner quick-reply target validation.
import { botItemQuestionShape } from '../../shared/bots/bot-item-ask'
import { isOpenBotItemStatus } from '../../shared/bots/bot-items'
import type SyncDatabase from '../sqlite/sync-database'
import { BotItemError } from './bot-item-error'
import { botItemOriginMatches, type BotItemSlackAnswerGuard } from './bot-item-answer-format'
import { hasItemSlackIntentsTable, readItemSlackOrigin } from './bot-item-slack-intents'
import { integer, text } from './bot-items-rows'
import { liveWaitingAsk } from './bot-item-waiting-ask-keep'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

/** Validates either a strict Slack card answer or a general owner quick-reply target inside the tx. */
export function assertBotItemOwnerQuestionTarget(
  db: SyncDatabase,
  item: BotItemRecord,
  question: BotItemEventRecord | null,
  waitingAsk: number | null,
  botQuestion: (eventId: number) => BotItemEventRecord | null,
  questionEventId: number | undefined,
  slackAnswer: BotItemSlackAnswerGuard | undefined
): void {
  if (slackAnswer) {
    if (questionEventId !== undefined && questionEventId !== slackAnswer.askEventId) {
      throw new BotItemError('item_changed', 'This question is no longer active.')
    }
    assertBotItemSlackAnswerTarget(db, item, question, waitingAsk, botQuestion, slackAnswer)
    return
  }
  if (questionEventId === undefined) {
    return
  }
  if (!isOpenBotItemStatus(item.status)) {
    throw new BotItemError('item_closed', `Item ${item.number} is closed.`)
  }
  if (question === null && waitingAsk === null) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} is no longer waiting on that question.`
    )
  }
  // A reply naming a replaced set is refused even when the persisted question lags the kept ask.
  // The stored prose question is itself still current while no newer structured ask replaced it:
  // pairing keeps the older structured ask open beside it, so naming it stays answerable.
  const liveAskId = liveWaitingAsk(question, waitingAsk)
  const currentProse =
    question !== null &&
    question.id === questionEventId &&
    botItemQuestionShape(question.data).decisions.length === 0 &&
    (waitingAsk === null || waitingAsk < question.id)
  if (
    !currentProse &&
    (liveAskId !== null ? questionEventId !== liveAskId : question?.id !== questionEventId)
  ) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} has a new question. Read it, then reply.`
    )
  }
}

/** Enforces exact active Slack cycle, status, bot, root, origin, and question inside the write tx. */
function assertBotItemSlackAnswerTarget(
  db: SyncDatabase,
  item: BotItemRecord,
  question: BotItemEventRecord | null,
  waitingAsk: number | null,
  botQuestion: (eventId: number) => BotItemEventRecord | null,
  guard: BotItemSlackAnswerGuard
): void {
  if (!isOpenBotItemStatus(item.status)) {
    throw new BotItemError('item_closed', 'This item is closed.')
  }
  if (
    item.status !== 'needs_you' ||
    item.ownerBotId !== guard.botId ||
    item.chatId !== guard.rootChatId ||
    item.assigneeKind !== null
  ) {
    throw new BotItemError('item_changed', 'This question is no longer open.')
  }
  if (!botItemOriginMatches(readItemSlackOrigin(db, item.uid), guard)) {
    throw new BotItemError('item_changed', 'This question origin no longer matches.')
  }
  if (!hasItemSlackIntentsTable(db)) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
  const intent = db
    .prepare(
      `SELECT desired_event, account_id, host_id, bot_id, root_chat_id, source, external_id
         FROM item_slack_intents
        WHERE item_uid = ? AND cycle = ? AND state = 'open'
        LIMIT 1`
    )
    .get(item.uid, guard.cycle)
  if (
    !intent ||
    integer(intent, 'desired_event') !== guard.askEventId ||
    text(intent, 'account_id') !== guard.accountId ||
    text(intent, 'host_id') !== guard.hostId ||
    text(intent, 'bot_id') !== guard.botId ||
    text(intent, 'root_chat_id') !== guard.rootChatId ||
    text(intent, 'source') !== 'slack' ||
    text(intent, 'external_id') !== guard.externalId
  ) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
  const target = botQuestion(guard.askEventId)
  if (
    !target ||
    target.itemUid !== item.uid ||
    target.kind !== 'commented' ||
    target.actor.kind !== 'bot' ||
    target.actor.botId !== guard.botId ||
    target.actor.chatId !== guard.rootChatId ||
    target.data.suppressSlackOriginCard === true
  ) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
  const isStructured = botItemQuestionShape(target.data).decisions.length > 0
  const matchesActive = isStructured
    ? question?.id === guard.askEventId ||
      (question !== null &&
        botItemQuestionShape(question.data).decisions.length === 0 &&
        waitingAsk === guard.askEventId)
    : question?.id === guard.askEventId && waitingAsk === null
  if (!matchesActive) {
    throw new BotItemError('item_changed', 'This question is no longer active.')
  }
}
