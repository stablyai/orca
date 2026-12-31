// 1:1 telegramBotId -> botId router: DMs, groups, reply chains, forum topics, auth & callbacks.
import { LocalConnectorAdmission, type AdmissionDecision } from '../local-connectors/admission'
import { isTooOldToAnswer } from '../local-connectors/message-age'
import { WORKING_TEXT } from '../local-connectors/plan-steps'
import { localSenderRole } from '../local-connectors/sender-role'
import { botTelegramBots, type Bot } from '#shared/bot-types'
import { clipAtWord, sliceAtGraphemeCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { TelegramMessage, TelegramUpdate, TelegramUser } from './telegram-api-types'
import {
  addressesOther,
  displayNameOf,
  getRealReply,
  isBotAddressed,
  parseTelegramCallbackDecision,
  stripMention,
  telegramConversationExternalId,
  telegramGreetingNotice,
  telegramGroupBinding,
  telegramTurnAwayNotice,
  toTelegramBotRef,
  type TelegramBotRef,
  type TelegramConversationTarget,
  type TelegramRouteDecision,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramBotCredential } from './telegram-credential-store'
import { telegramTextWithLinks } from './telegram-linked-text'
import { hasTelegramAttachments, senderMentionsTelegramBot } from './telegram-media'
import {
  claimTelegramMessage,
  claimTelegramUpdate,
  releaseTelegramUpdate
} from './telegram-message-claims'
import type { TelegramUnaskedMessage } from './telegram-message-triggers'
import { quotedTelegramContext, splitForwardedText } from './telegram-quoted-message'
import type { TelegramRecentContext } from './telegram-recent-context'
import type { TelegramStateStore } from './telegram-state-store'

const ANDROID_TOPIC_WINDOW_MS = 10_000
const TOPIC_NAMING_WINDOW_MS = 30_000
const MAX_TOPIC_NAME = 80 // as for Slack and Discord threads
const IGNORE: TelegramRouteDecision = { kind: 'ignore' }

const isTelegramGroup = ({ chat }: TelegramMessage): boolean =>
  chat.type === 'group' || chat.type === 'supergroup'

/** An assistant's status line, which is gone once it has answered. A caption, a forward or a link
 *  (its address is added) says more. */
const isStatusLine = (msg: TelegramMessage): boolean =>
  msg.text !== undefined && !msg.forward_origin && telegramTextWithLinks(msg) === WORKING_TEXT

/** The name a private topic gets from its very first message, right after it was made. Telegram doesn't
 *  tell a bot when a person renames one, so naming it any later could undo that. */
function firstMessageTopicName(
  msg: TelegramMessage,
  { botUsername }: TelegramBotRef,
  now: number
): string | undefined {
  // Each message in a topic replies to the one that made it; the first has the next number.
  const made = msg.reply_to_message
  const isFirst =
    made?.forum_topic_created?.is_name_implicit && msg.message_id === made.message_id + 1
  // Someone else's words name nothing; without its own topic number it may be from outside it.
  const isOwn = msg.message_thread_id && !msg.forward_origin && !msg.via_bot
  if (!isFirst || !isOwn || now - made.date * 1_000 > TOPIC_NAMING_WINDOW_MS) {
    return undefined
  }
  const entities = msg.entities ?? msg.caption_entities
  const own = stripMention(msg.text ?? msg.caption ?? '', botUsername, entities)
  const line = own.replace(/\s+/g, ' ')
  const clipped = clipAtWord(line, MAX_TOPIC_NAME)
  // Cut again at the same place, never inside a combined emoji.
  const name =
    clipped === line ? line : `${sliceAtGraphemeCodeUnitLimit(line, clipped.length - 1)}…`
  // An emoji can hold a digit or a letter. Without words, or with a bare command, nothing changes.
  const words = name.replace(/\p{Emoji}(?:\uFE0F\u20E3?|\u20E3)/gu, '')
  return /[\p{L}\p{N}]/u.test(words) && !/^(?:[/!]\S*$|\/start\s)/.test(name) ? name : undefined
}

export class TelegramRouter {
  private readonly admission: LocalConnectorAdmission
  private readonly privateTopics = new Map<string, { threadId: number; at: number }>()

  constructor(
    private readonly deps: {
      stateStore: TelegramStateStore
      recentContext: TelegramRecentContext
      getBot: (botId: string) => Bot | null
      /** A bot connected by token has no owner yet: true when this DM's text is its pair code. */
      claimOwner?: (telegramBotId: string, from: TelegramUser, text: string) => Promise<boolean>
      now?: () => number
      onUnaskedMessage?: (heard: TelegramUnaskedMessage) => Promise<void>
      /** Asked before a message is recorded: whether it answered a question, so it goes no further. */
      answeredByTyping?: (routed: TelegramRoutedMessage) => Promise<boolean>
      /** Whether a chat on this host answers the conversation. */
      hasChat?: (externalId: string) => boolean
    }
  ) {
    this.admission = new LocalConnectorAdmission('telegram', { now: deps.now })
  }

  async routeUpdate(
    cred: TelegramBotCredential,
    update: TelegramUpdate
  ): Promise<TelegramRouteDecision> {
    const now = this.deps.now?.() ?? Date.now()
    const bot = this.deps.getBot(cred.botId)
    if (
      !bot ||
      (bot.paused && (!cred.ownerUserId || (!update.message && !update.callback_query))) ||
      !(await claimTelegramUpdate(this.deps.stateStore, cred.telegramBotId, update, now))
    ) {
      return IGNORE
    }
    const botRef = toTelegramBotRef(cred)
    if (!cred.ownerUserId) {
      return this.routeUnclaimed(botRef, bot, update.message)
    }
    if (update.callback_query) {
      const current = this.deps.getBot(cred.botId)
      if (!current) {
        return IGNORE
      }
      const role =
        localSenderRole(
          current,
          'telegram',
          botRef.telegramBotId,
          botRef.ownerUserId,
          String(update.callback_query.from.id)
        ) ?? 'unauthorized'
      const decision = parseTelegramCallbackDecision(botRef, current, update.callback_query, role)
      return (bot.paused || current.paused) &&
        !(decision.kind === 'callback' && decision.action === 'stop')
        ? IGNORE
        : decision
    }
    return update.channel_post || !update.message
      ? IGNORE
      : this.routeMessage(botRef, bot, update.message, now)
  }

  release = (telegramBotId: string, update: TelegramUpdate): Promise<void> =>
    releaseTelegramUpdate(this.deps.stateStore, telegramBotId, update)

  private async routeMessage(
    botRef: TelegramBotRef,
    bot: Bot,
    msg: TelegramMessage,
    now: number
  ): Promise<TelegramRouteDecision> {
    const botId = botRef.telegramBotId
    // Told in the old group and in the new one, in either order.
    const oldId = msg.migrate_from_chat_id ?? msg.chat.id
    const newId = msg.migrate_to_chat_id ?? msg.chat.id
    if (oldId !== newId) {
      if (await this.deps.stateStore.migrateChat(botId, oldId, newId)) {
        this.deps.recentContext.migrateChat(botId, oldId, newId)
      }
      return IGNORE
    }
    const author = await this.senderToHear(botRef, bot, msg, now)
    if (!author) {
      return IGNORE
    }
    const isGroup = isTelegramGroup(msg)
    const rawText = (msg.text ?? msg.caption ?? '').trim()
    const text = telegramTextWithLinks(msg)
    const tooOld = isTooOldToAnswer(msg.date * 1_000, isGroup, now)

    if (msg.chat.type === 'private') {
      if (tooOld) {
        return IGNORE
      }
      const topicKey = `${botId}:${msg.chat.id}`
      if (msg.forum_topic_created && msg.message_thread_id) {
        this.privateTopics.set(topicKey, { threadId: msg.message_thread_id, at: now })
        return IGNORE
      }
      let threadId =
        msg.is_topic_message && msg.message_thread_id !== 1 ? msg.message_thread_id : undefined
      const recent =
        msg.message_thread_id === undefined ? this.privateTopics.get(topicKey) : undefined
      if (recent && now - recent.at <= ANDROID_TOPIC_WINDOW_MS) {
        threadId = recent.threadId
        this.privateTopics.delete(topicKey)
      }
      const decision = this.admission.evaluate(
        bot,
        botRef.ownerUserId,
        {
          accountId: botId,
          place: { kind: 'dm', chatId: String(msg.chat.id) },
          author,
          text: rawText
        },
        now
      )
      if (decision.kind === 'notice') {
        return telegramTurnAwayNotice(botRef, msg, decision.text, decision.releaseNotice, threadId)
      }
      if (decision.kind !== 'admit') {
        return IGNORE
      }
      if (rawText === '/start' && !msg.forward_origin) {
        return telegramGreetingNotice(botRef, msg.chat.id, author.name, bot.name, threadId)
      }
      // An album can hold more files than one request takes; the rest are fetched from here.
      if (msg.album) {
        this.deps.recentContext.pushMessage(botId, threadId, msg, author)
      }
      const target: TelegramConversationTarget = threadId
        ? { telegramBotId: botId, chatId: msg.chat.id, kind: 'topic', threadId }
        : { telegramBotId: botId, chatId: msg.chat.id, kind: 'dm' }
      const own = splitForwardedText(msg, text)
      const routed: TelegramRoutedMessage = {
        kind: 'message',
        bot,
        botRef,
        message: msg,
        externalId: telegramConversationExternalId(target),
        target,
        text: own.text,
        senderId: author.id,
        senderName: author.name,
        role: decision.role,
        isDm: true,
        isNewThread: false,
        context: [...quotedTelegramContext(botRef, bot, msg), ...own.forwarded],
        topicName: firstMessageTopicName(msg, botRef, now)
      }
      return (await this.deps.answeredByTyping?.(routed)) ? IGNORE : routed
    }

    if (!isGroup) {
      return IGNORE
    }
    if (!author.fromBot || author.asks) {
      await this.deps.stateStore.recordGroupChat(botId, msg.chat.id)
    }
    if (tooOld) {
      return IGNORE
    }
    const topicId =
      msg.chat.is_forum && msg.is_topic_message === true && msg.message_thread_id !== 1
        ? msg.message_thread_id || undefined
        : undefined
    const reply = getRealReply(msg)
    const bound = this.openThreadOf(botId, msg.chat.id, topicId, reply?.message_id)
    // A run answers in a reply chain, inside a topic too.
    const isTopic = topicId !== undefined && bound?.kind !== 'chain'
    const hasMedia = hasTelegramAttachments(msg)
    if (
      !rawText &&
      !hasMedia &&
      localSenderRole(bot, 'telegram', botId, botRef.ownerUserId, author.id)
    ) {
      return IGNORE
    }
    const g = telegramGroupBinding(botId, bot.id, msg, topicId, bound, now)
    const mentioned = author.fromBot
      ? author.asks
      : bot.telegramMentionOnly
        ? senderMentionsTelegramBot(msg, botRef)
        : isBotAddressed(msg, botId, botRef.botUsername)
    // A bound topic normally admits follow-ups. Treat an untagged line like a muted reply
    // so it stays in context without starting an automation or reopening a thread.
    const decision: AdmissionDecision =
      bot.telegramMentionOnly && !mentioned
        ? { kind: 'ignore', muted: true }
        : await this.admission.evaluateThread(
            bot,
            botRef.ownerUserId,
            {
              accountId: botId,
              place: g.place,
              author,
              text: text || null,
              hasContent: Boolean(rawText || hasMedia),
              mentioned,
              addressedToOther: isTopic && addressesOther(msg, botId, botRef.botUsername),
              // Each new message starts a chain of its own, so bots are capped by group and topic.
              conversationId: `${msg.chat.id}:${topicId ?? ''}`
            },
            now
          )
    const hear = (overheard = false) =>
      this.deps.recentContext.pushMessage(
        botId,
        topicId,
        msg,
        { ...author, overheard },
        bound?.rootMessageId
      )
    if (decision.kind !== 'admit') {
      // A paused bot keeps nothing, so no paused message reaches a later request's context.
      if (!bot.paused && !(author.fromBot && isStatusLine(msg))) {
        hear(author.fromBot)
      }
      // Another bot's is only context for a person's request: it starts and answers nothing.
      if (author.fromBot) {
        return IGNORE
      }
      if (decision.kind === 'notice') {
        return telegramTurnAwayNotice(botRef, msg, decision.text, decision.releaseNotice, topicId)
      }
      if (decision.kind === 'ignore' && decision.muted && bound?.kind === 'chain') {
        await this.deps.stateStore.addMessageToThread(botId, bound.conversationId, g.itemIds, now)
      }
      // An explicit mention can also be ignored during a refusal notice's cooldown.
      if (decision.kind === 'ignore' && !decision.muted && !bot.telegramMentionOnly) {
        await this.deps.onUnaskedMessage?.({ botRef, bot, message: msg, text, topicId })
      }
      return IGNORE
    }
    const own = splitForwardedText(msg, text)
    if (!msg.forward_origin) {
      own.text = telegramTextWithLinks(msg, botRef.botUsername) || (hasMedia ? '' : text)
    }
    const routed: TelegramRoutedMessage = {
      kind: 'message',
      bot,
      botRef,
      message: msg,
      externalId: g.externalId,
      target: g.target,
      text: own.text,
      senderId: author.id,
      senderName: author.name,
      role: decision.role,
      isDm: false,
      isNewThread: !bound,
      context: []
    }
    if (await this.deps.answeredByTyping?.(routed)) {
      // Replies to it still belong to its thread.
      if (bound) {
        await this.deps.stateStore.addMessageToThread(botId, bound.conversationId, g.itemIds, now)
      }
      return IGNORE
    }
    hear()
    await this.deps.stateStore.bindThread(botId, g.thread)
    const quoted = quotedTelegramContext(
      botRef,
      bot,
      msg,
      decision.reopenedLeftThread ? null : bound
    )
    // A quote never says how to download its files, so a message with files is handed over as well.
    const whole = !msg.quote && reply && !hasTelegramAttachments(reply)
    const recent =
      !bound || isTopic || decision.reopenedLeftThread || bot.telegramMentionOnly
        ? this.deps.recentContext.readContextItems(
            botId,
            msg.chat.id,
            topicId,
            msg.message_id,
            bot,
            botRef.ownerUserId,
            bound || decision.reopenedLeftThread ? (bound?.lastHandledMessageId ?? 0) : undefined,
            bound?.rootMessageId,
            isTopic && !decision.reopenedLeftThread,
            whole && quoted.length > 0 ? reply.message_id : undefined
          )
        : []
    return { ...routed, context: [...recent, ...quoted, ...own.forwarded] }
  }

  /** Claims a message and records who sent it; null when nothing more is done with it. */
  private async senderToHear(
    botRef: TelegramBotRef,
    bot: Bot,
    msg: TelegramMessage,
    now: number
  ): Promise<{ id: string; name: string; fromBot: boolean; asks: boolean } | null> {
    const from = msg.from
    if (!from) {
      return null
    }
    const botId = botRef.telegramBotId
    const author = { id: String(from.id), name: displayNameOf(from), fromBot: from.is_bot }
    const { id: userId, name, fromBot } = author
    const isGroup = isTelegramGroup(msg)
    // An anonymous admin (sender_chat) also arrives as a bot: one account shared by every group.
    const isOwn = () => botTelegramBots(bot).some((each) => each.telegramBotId === userId)
    if (fromBot && (!isGroup || msg.sender_chat || userId === botId || isOwn())) {
      return null
    }
    if (!(await claimTelegramMessage(this.deps.stateStore, botId, msg, now))) {
      return null
    }
    const person = {
      userId,
      name,
      username: from.username,
      ...(fromBot ? { app: true as const } : {}),
      seenInDm: msg.chat.type === 'private'
    }
    await this.deps.stateStore.recordPerson(botId, person, now)
    // A reply to this bot isn't enough from another one: assistants answer each other with replies.
    const namedInGroup = fromBot && senderMentionsTelegramBot(msg, botRef)
    const ignored = this.admission.isIgnoredSender(author, { botSenderId: botId, namedInGroup })
    return ignored && !fromBot ? null : { ...author, asks: !ignored }
  }

  /** The thread a group message continues; a run that failed to start leaves its thread to people. */
  private openThreadOf(botId: string, chatId: number, topicId?: number, replyId?: number) {
    const { stateStore, hasChat } = this.deps
    const chain =
      replyId === undefined ? null : stateStore.findThreadByReply(botId, chatId, replyId)
    return chain && !(chain.openedByRun && !hasChat?.(chain.conversationId))
      ? chain
      : topicId === undefined
        ? null
        : stateStore.findThreadByTopic(botId, chatId, topicId)
  }

  /** Until someone claims it, the bot answers no one; only its pair code in a DM is read. */
  private async routeUnclaimed(
    botRef: TelegramBotRef,
    bot: Bot,
    msg: TelegramMessage | undefined
  ): Promise<TelegramRouteDecision> {
    const from = msg?.from
    if (!msg || msg.chat.type !== 'private' || !from || from.is_bot || !msg.text) {
      return IGNORE
    }
    if (!(await this.deps.claimOwner?.(botRef.telegramBotId, from, msg.text))) {
      return IGNORE
    }
    const threadId =
      msg.is_topic_message && msg.message_thread_id !== 1 ? msg.message_thread_id : undefined
    return telegramGreetingNotice(botRef, msg.chat.id, displayNameOf(from), bot.name, threadId)
  }
}
