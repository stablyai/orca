// 1:1 telegramBotId -> botId router: DMs, groups, reply chains, forum topics, auth & callbacks.
import { LocalConnectorAdmission, localConnectorContextItem } from '../local-connectors/admission'
import { localSenderRole } from '../local-connectors/sender-role'
import type { Bot } from '../../shared/bot-types'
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
  type TelegramRouteDecision
} from './telegram-addressing'
import type { TelegramBotCredential } from './telegram-credential-store'
import { telegramTextWithLinks } from './telegram-linked-text'
import { hasTelegramAttachments } from './telegram-media'
import { quotedTelegramContext } from './telegram-quoted-message'
import type { TelegramRecentContext } from './telegram-recent-context'
import type { TelegramStateStore } from './telegram-state-store'

const DM_MAX_AGE_SEC = 86_400
const GROUP_MAX_AGE_SEC = 1_800
const ANDROID_TOPIC_WINDOW_MS = 10_000
const IGNORE: TelegramRouteDecision = { kind: 'ignore' }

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
      onChatMigrated?: (oldId: string, newId: string) => void
      /** A private chat's topic was created or edited, by someone who may ask or not. */
      onPrivateTopic?: (telegramBotId: string, msg: TelegramMessage, mayAsk: boolean) => void
      now?: () => number
    }
  ) {
    this.admission = new LocalConnectorAdmission('telegram', { now: deps.now })
  }

  clearTeammateContext = (telegramBotId: string): void =>
    this.admission.clearTeammateContext(telegramBotId)

  async routeUpdate(
    cred: TelegramBotCredential,
    update: TelegramUpdate
  ): Promise<TelegramRouteDecision> {
    const now = this.deps.now?.() ?? Date.now()
    const bot = this.deps.getBot(cred.botId)
    if (
      !bot ||
      (bot.paused && (!update.message || !cred.ownerUserId)) ||
      !(await this.deps.stateStore.claimMessage(cred.telegramBotId, `u:${update.update_id}`, now))
    ) {
      return IGNORE
    }
    const botRef = toTelegramBotRef(cred)
    if (!cred.ownerUserId) {
      return this.routeUnclaimed(botRef, bot, update.message)
    }
    if (update.callback_query) {
      const role =
        localSenderRole(
          bot,
          'telegram',
          botRef.telegramBotId,
          botRef.ownerUserId,
          String(update.callback_query.from.id)
        ) ?? 'unauthorized'
      return parseTelegramCallbackDecision(botRef, bot, update.callback_query, role)
    }
    return update.channel_post || !update.message
      ? IGNORE
      : this.routeMessage(botRef, bot, update.message, now)
  }

  /** Undoes this update's claims after its handler failed, so the poller's retry is not ignored. */
  release(telegramBotId: string, update: TelegramUpdate): Promise<void> {
    const msg = update.message
    const keys = [`u:${update.update_id}`, ...(msg ? [`m:${msg.chat.id}:${msg.message_id}`] : [])]
    return this.deps.stateStore.releaseMessages(telegramBotId, keys)
  }

  private async routeMessage(
    botRef: TelegramBotRef,
    bot: Bot,
    msg: TelegramMessage,
    now: number
  ): Promise<TelegramRouteDecision> {
    const botId = botRef.telegramBotId
    if (msg.migrate_to_chat_id !== undefined) {
      const moved = await this.deps.stateStore.migrateChat(
        botId,
        msg.chat.id,
        msg.migrate_to_chat_id
      )
      this.deps.recentContext.migrateChat(botId, msg.chat.id, msg.migrate_to_chat_id)
      moved.forEach((p) => this.deps.onChatMigrated?.(p.oldConversationId, p.newConversationId))
      return IGNORE
    }
    const from = msg.from
    if (!from) {
      return IGNORE
    }
    const author = { id: String(from.id), name: displayNameOf(from), fromBot: from.is_bot }
    if (
      this.admission.isIgnoredSender(author, botId) ||
      !(await this.deps.stateStore.claimMessage(botId, `m:${msg.chat.id}:${msg.message_id}`, now))
    ) {
      return IGNORE
    }
    const { id: userId, name } = author
    const person = { userId, name, username: from.username, seenInDm: msg.chat.type === 'private' }
    await this.deps.stateStore.recordPerson(botId, person, now)
    const rawText = (msg.text ?? msg.caption ?? '').trim()
    const text = telegramTextWithLinks(msg)
    const ageSec = Math.floor(now / 1000) - msg.date

    if (msg.chat.type === 'private') {
      if (ageSec > DM_MAX_AGE_SEC) {
        return IGNORE
      }
      const topicKey = `${botId}:${msg.chat.id}`
      if ((msg.forum_topic_created || msg.forum_topic_edited) && msg.message_thread_id) {
        if (msg.forum_topic_created) {
          this.privateTopics.set(topicKey, { threadId: msg.message_thread_id, at: now })
        }
        const role = localSenderRole(bot, 'telegram', botId, botRef.ownerUserId, userId)
        this.deps.onPrivateTopic?.(botId, msg, role !== null)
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
      if (rawText === '/start') {
        return telegramGreetingNotice(botRef, msg.chat.id, author.name, bot.name, threadId)
      }
      // An album can hold more files than one request takes; the rest are fetched from here.
      if (msg.album) {
        this.deps.recentContext.pushMessage(botId, threadId, msg, author)
      }
      const target: TelegramConversationTarget = threadId
        ? { telegramBotId: botId, chatId: msg.chat.id, kind: 'topic', threadId }
        : { telegramBotId: botId, chatId: msg.chat.id, kind: 'dm' }
      return {
        kind: 'message',
        bot,
        botRef,
        message: msg,
        externalId: telegramConversationExternalId(target),
        target,
        text,
        senderId: author.id,
        senderName: author.name,
        role: decision.role,
        isDm: true,
        isNewThread: false,
        context: quotedTelegramContext(botRef, bot, msg)
      }
    }

    if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
      return IGNORE
    }
    await this.deps.stateStore.recordGroupChat(botId, msg.chat.id)
    if (ageSec > GROUP_MAX_AGE_SEC) {
      return IGNORE
    }
    const topicId =
      msg.chat.is_forum && msg.is_topic_message === true && msg.message_thread_id !== 1
        ? msg.message_thread_id || undefined
        : undefined
    const isTopic = topicId !== undefined
    const reply = getRealReply(msg)
    const bound =
      isTopic && topicId !== undefined
        ? this.deps.stateStore.findThreadByTopic(botId, msg.chat.id, topicId)
        : reply
          ? this.deps.stateStore.findThreadByReply(botId, msg.chat.id, reply.message_id)
          : null
    // A paused bot keeps nothing, so no paused message reaches a later request's context.
    if (!bot.paused) {
      this.deps.recentContext.pushMessage(botId, topicId, msg, author, bound?.rootMessageId)
    }
    const hasMedia = hasTelegramAttachments(msg)
    if (
      !rawText &&
      !hasMedia &&
      localSenderRole(bot, 'telegram', botId, botRef.ownerUserId, author.id)
    ) {
      return IGNORE
    }
    const g = telegramGroupBinding(botId, bot.id, msg, topicId, bound, now)
    const decision = await this.admission.evaluateThread(
      bot,
      botRef.ownerUserId,
      {
        accountId: botId,
        place: g.place,
        author,
        text: text || null,
        hasContent: Boolean(rawText || hasMedia),
        mentioned: isBotAddressed(msg, botId, botRef.botUsername),
        addressedToOther: isTopic && addressesOther(msg, botId, botRef.botUsername),
        bufferTeammate: isTopic
      },
      now
    )
    if (decision.kind === 'notice') {
      return telegramTurnAwayNotice(botRef, msg, decision.text, decision.releaseNotice, topicId)
    }
    if (decision.kind !== 'admit') {
      if (decision.kind === 'ignore' && decision.muted && bound?.kind === 'chain') {
        await this.deps.stateStore.addMessageToThread(botId, bound.conversationId, g.itemIds, now)
      }
      return IGNORE
    }
    try {
      await this.deps.stateStore.bindThread(botId, g.thread)
    } catch (error) {
      decision.restoreTeammateContext()
      throw error
    }
    const quoted = quotedTelegramContext(
      botRef,
      bot,
      msg,
      decision.reopenedLeftThread ? null : bound
    )
    const recent =
      !bound || decision.reopenedLeftThread
        ? this.deps.recentContext.readContextItems(
            botId,
            msg.chat.id,
            topicId,
            msg.message_id,
            bot,
            botRef.ownerUserId,
            decision.reopenedLeftThread ? (bound?.lastHandledMessageId ?? 0) : undefined,
            bound?.rootMessageId
          )
        : []
    return {
      kind: 'message',
      bot,
      botRef,
      message: msg,
      externalId: g.externalId,
      target: g.target,
      text: stripMention(text, botRef.botUsername) || (hasMedia ? '' : text),
      senderId: author.id,
      senderName: author.name,
      role: decision.role,
      isDm: false,
      isNewThread: !bound,
      context: [
        ...recent,
        ...decision.teammateContext.map((line) => localConnectorContextItem(line, null)),
        ...quoted
      ]
    }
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
