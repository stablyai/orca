// 1:1 telegramBotId -> botId router: DMs, groups, reply chains, forum topics, auth & callbacks.
import {
  canIncludeLocalGroupAttachments,
  LocalConnectorAdmission,
  localConnectorContextItem,
  localSenderRole
} from '../local-connectors/admission'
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
  telegramTurnAwayNotice,
  toTelegramBotRef,
  type TelegramBotRef,
  type TelegramConversationTarget,
  type TelegramRouteDecision
} from './telegram-addressing'
import type { TelegramBotCredential } from './telegram-credential-store'
import { formatTelegramMessageRef } from './telegram-action-refs'
import { listTelegramAttachments } from './telegram-media'
import {
  formatTelegramTeammateText,
  telegramForumTopicId,
  type TelegramRecentContext
} from './telegram-recent-context'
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
    const botId = botRef.telegramBotId
    if (!cred.ownerUserId) {
      return this.routeUnclaimed(botRef, bot, update.message)
    }
    if (update.callback_query) {
      const sender = String(update.callback_query.from.id)
      const role =
        localSenderRole(bot, 'telegram', botId, botRef.ownerUserId, sender) ?? 'unauthorized'
      return parseTelegramCallbackDecision(botRef, bot, update.callback_query, role)
    }
    if (update.edited_message) {
      this.deps.recentContext.updateEdited(botId, update.edited_message, (a) =>
        this.admission.isIgnoredSender(a, botId)
      )
      return IGNORE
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
      const newChatId = msg.migrate_to_chat_id
      const moved = await this.deps.stateStore.migrateChat(botId, msg.chat.id, newChatId)
      this.deps.recentContext.migrateChat(botId, msg.chat.id, newChatId)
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
    const ageSec = Math.floor(now / 1000) - msg.date

    if (msg.chat.type === 'private') {
      if (ageSec > DM_MAX_AGE_SEC) {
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
      const place = { kind: 'dm' as const, chatId: String(msg.chat.id) }
      const decision = this.admission.evaluate(
        bot,
        botRef.ownerUserId,
        { accountId: botId, place, author, text: rawText },
        now
      )
      if (decision.kind !== 'admit') {
        return decision.kind === 'notice'
          ? telegramTurnAwayNotice(botRef, msg, decision.text, decision.releaseNotice, threadId)
          : IGNORE
      }
      if (rawText === '/start') {
        return telegramGreetingNotice(botRef, msg.chat.id, author.name, bot.name, threadId)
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
        text: rawText,
        senderId: author.id,
        senderName: author.name,
        role: decision.role,
        isDm: true,
        isNewThread: false,
        context: []
      }
    }

    if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
      return IGNORE
    }
    await this.deps.stateStore.recordGroupChat(botId, msg.chat.id)
    if (ageSec > GROUP_MAX_AGE_SEC) {
      return IGNORE
    }
    const topicId = telegramForumTopicId(msg)
    const isTopic = topicId !== undefined
    const attachments = listTelegramAttachments(msg)
    const hasMedia = attachments.length > 0
    // A paused bot keeps nothing, so no paused message reaches a later request's context.
    if (!bot.paused) {
      this.deps.recentContext.push(botId, msg.chat.id, topicId, {
        messageId: msg.message_id,
        senderId: author.id,
        senderName: author.name,
        text: rawText,
        attachments,
        timestampSec: msg.date
      })
    }
    const addressed = isBotAddressed(msg, botId, botRef.botUsername)
    const reply = getRealReply(msg)
    const bound =
      isTopic && topicId !== undefined
        ? this.deps.stateStore.findThreadByTopic(botId, msg.chat.id, topicId)
        : reply
          ? this.deps.stateStore.findThreadByReply(botId, msg.chat.id, reply.message_id)
          : null
    const owner = botRef.ownerUserId
    const chatStr = String(msg.chat.id)
    const roleOf = (id: string) => localSenderRole(bot, 'telegram', botId, owner, id)
    if (!rawText && !hasMedia && roleOf(author.id)) {
      return IGNORE
    }
    const canDownload = (id: string) =>
      canIncludeLocalGroupAttachments(bot, 'telegram', botId, owner, chatStr, id)
    const ref =
      hasMedia && canDownload(author.id)
        ? formatTelegramMessageRef(botId, msg.chat.id, msg.message_id, topicId)
        : null
    const place = { kind: 'group' as const, chatId: chatStr, threadId: bound?.conversationId }
    const decision = this.admission.evaluate(
      bot,
      owner,
      {
        accountId: botId,
        place,
        author,
        text: formatTelegramTeammateText(rawText, attachments, ref),
        hasContent: Boolean(rawText || hasMedia),
        mentioned: addressed,
        addressedToOther: isTopic && addressesOther(msg, botId, botRef.botUsername),
        bufferTeammate: isTopic
      },
      now
    )
    if (decision.kind !== 'admit') {
      return decision.kind === 'notice'
        ? telegramTurnAwayNotice(botRef, msg, decision.text, decision.releaseNotice, topicId)
        : IGNORE
    }
    const rootMessageId = bound?.rootMessageId ?? msg.message_id
    const target: TelegramConversationTarget =
      isTopic && topicId !== undefined
        ? { telegramBotId: botId, chatId: msg.chat.id, kind: 'topic', threadId: topicId }
        : { telegramBotId: botId, chatId: msg.chat.id, kind: 'chain', rootMessageId }
    const externalId = telegramConversationExternalId(target)
    try {
      await this.deps.stateStore.bindThread(botId, {
        conversationId: externalId,
        botId: bot.id,
        chatId: msg.chat.id,
        kind: target.kind,
        threadId: target.threadId,
        rootMessageId: target.rootMessageId,
        messageIds: target.kind === 'chain' ? [rootMessageId, msg.message_id] : [msg.message_id],
        updatedAt: now
      })
    } catch (error) {
      decision.restoreTeammateContext()
      throw error
    }
    const recent = bound
      ? []
      : this.deps.recentContext.readContextItems(
          botId,
          msg.chat.id,
          topicId,
          msg.message_id,
          roleOf,
          canDownload
        )
    const teammateItems = decision.teammateContext.map((l) => localConnectorContextItem(l, null))
    return {
      kind: 'message',
      bot,
      botRef,
      message: msg,
      externalId,
      target,
      text: stripMention(rawText, botRef.botUsername) || (hasMedia ? '' : rawText),
      senderId: author.id,
      senderName: author.name,
      role: decision.role,
      isDm: false,
      isNewThread: !bound,
      context: [...recent, ...teammateItems]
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
