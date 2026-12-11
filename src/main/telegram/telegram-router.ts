// 1:1 telegramBotId -> botId router: DMs, groups, reply chains, forum topics, auth & callbacks.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import { BoundedMap } from '../../shared/collections/bounded-map'
import type { TelegramMessage, TelegramUpdate, TelegramUser } from './telegram-api-types'
import {
  addressesOther,
  displayNameOf,
  getRealReply,
  isBotAddressed,
  parseTelegramCallbackDecision,
  stripMention,
  telegramConversationExternalId,
  toTelegramBotRef,
  type TelegramBotRef,
  type TelegramConversationTarget,
  type TelegramRouteDecision
} from './telegram-addressing'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramRecentContext } from './telegram-recent-context'
import type { TelegramStateStore } from './telegram-state-store'

const UNAUTH_COOLDOWN_MS = 3_600_000
const DM_MAX_AGE_SEC = 86_400
const GROUP_MAX_AGE_SEC = 1_800
const ANDROID_TOPIC_WINDOW_MS = 10_000

export class TelegramRouter {
  private readonly noticeAt = new BoundedMap<string, number>({ maxEntries: 1_000 })
  private readonly privateTopics = new BoundedMap<string, { threadId: number; at: number }>({
    maxEntries: 256
  })
  private readonly teammateCtx = new BoundedMap<string, string[]>({ maxEntries: 256 })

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
  ) {}

  async routeUpdate(
    cred: TelegramBotCredential,
    update: TelegramUpdate
  ): Promise<TelegramRouteDecision> {
    const now = this.deps.now?.() ?? Date.now()
    const bot = this.deps.getBot(cred.botId)
    if (!bot || bot.paused) {
      return { kind: 'ignore' }
    }
    const claimed = await this.deps.stateStore.claimMessage(
      cred.telegramBotId,
      `u:${update.update_id}`,
      now
    )
    if (!claimed) {
      return { kind: 'ignore' }
    }
    const botRef = toTelegramBotRef(cred)
    if (!cred.ownerUserId) {
      return this.routeUnclaimed(botRef, bot, update.message)
    }
    if (update.callback_query) {
      const role =
        this.authorize(botRef, bot, String(update.callback_query.from.id)) ?? 'unauthorized'
      return parseTelegramCallbackDecision(botRef, bot, update.callback_query, role)
    }
    if (update.channel_post || !update.message) {
      return { kind: 'ignore' }
    }
    return this.routeMessage(botRef, bot, update.message, now)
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
      return { kind: 'ignore' }
    }
    const from = msg.from
    if (!from || from.is_bot || String(from.id) === botId) {
      return { kind: 'ignore' }
    }
    if (
      !(await this.deps.stateStore.claimMessage(botId, `m:${msg.chat.id}:${msg.message_id}`, now))
    ) {
      return { kind: 'ignore' }
    }
    const senderId = String(from.id)
    const senderName = displayNameOf(from)
    await this.deps.stateStore.recordPerson(
      botId,
      { userId: senderId, name: senderName, username: from.username },
      now
    )
    const rawText = (msg.text ?? msg.caption ?? '').trim()
    const role = this.authorize(botRef, bot, senderId)
    const ageSec = Math.floor(now / 1000) - msg.date

    if (msg.chat.type === 'private') {
      if (ageSec > DM_MAX_AGE_SEC) {
        return { kind: 'ignore' }
      }
      const topicKey = `${botId}:${msg.chat.id}`
      if (msg.forum_topic_created && msg.message_thread_id) {
        this.privateTopics.set(topicKey, { threadId: msg.message_thread_id, at: now })
        return { kind: 'ignore' }
      }
      let threadId = msg.is_topic_message ? msg.message_thread_id : undefined
      const recent = threadId === undefined ? this.privateTopics.get(topicKey) : undefined
      if (recent && now - recent.at <= ANDROID_TOPIC_WINDOW_MS) {
        threadId = recent.threadId
        this.privateTopics.delete(topicKey)
      }
      if (!role) {
        return this.maybeUnauth(botRef, bot, msg, senderId, now, threadId)
      }
      if (rawText === '/start') {
        return {
          kind: 'notice',
          botRef,
          chatId: msg.chat.id,
          messageThreadId: threadId,
          text: `Hi ${senderName}! Send me a message anytime to ask ${bot.name}.`
        }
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
        senderId,
        senderName,
        role,
        isDm: true,
        isNewThread: false
      }
    }

    if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
      return { kind: 'ignore' }
    }
    await this.deps.stateStore.recordGroupChat(botId, msg.chat.id)
    if (ageSec > GROUP_MAX_AGE_SEC) {
      return { kind: 'ignore' }
    }
    const isTopic = Boolean(
      msg.chat.is_forum && msg.message_thread_id && msg.message_thread_id !== 1
    )
    const topicId = isTopic ? msg.message_thread_id : undefined
    this.deps.recentContext.push(botId, msg.chat.id, topicId, {
      messageId: msg.message_id,
      senderName,
      senderUsername: from.username,
      text: rawText,
      timestampSec: msg.date
    })
    const addressed = isBotAddressed(msg, botId, botRef.botUsername)
    const reply = getRealReply(msg)
    const bound =
      isTopic && topicId !== undefined
        ? this.deps.stateStore.findThreadByTopic(botId, msg.chat.id, topicId)
        : reply
          ? this.deps.stateStore.findThreadByReply(botId, msg.chat.id, reply.message_id)
          : null
    if (!addressed && !bound) {
      return { kind: 'ignore' }
    }
    if (!role) {
      if (addressed) {
        return this.maybeUnauth(botRef, bot, msg, senderId, now, topicId)
      }
      if (isTopic && bound && rawText) {
        const prev = this.teammateCtx.get(bound.conversationId) ?? []
        this.teammateCtx.set(
          bound.conversationId,
          [...prev, `- ${senderName}: ${rawText}`].slice(-20)
        )
      }
      return { kind: 'ignore' }
    }
    if (isTopic && !addressed && bound && addressesOther(msg, botId, botRef.botUsername)) {
      return { kind: 'ignore' }
    }
    const rootMessageId = bound?.rootMessageId ?? msg.message_id
    const target: TelegramConversationTarget =
      isTopic && topicId !== undefined
        ? { telegramBotId: botId, chatId: msg.chat.id, kind: 'topic', threadId: topicId }
        : { telegramBotId: botId, chatId: msg.chat.id, kind: 'chain', rootMessageId }
    const externalId = telegramConversationExternalId(target)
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
    const ring = !bound
      ? this.deps.recentContext.formatContextBlock(botId, msg.chat.id, topicId, msg.message_id)
      : null
    const buffered = this.teammateCtx.get(externalId)
    this.teammateCtx.delete(externalId)
    const team = buffered?.length
      ? `<teammate_context>\n${buffered.join('\n')}\n</teammate_context>`
      : null
    return {
      kind: 'message',
      bot,
      botRef,
      message: msg,
      externalId,
      target,
      text: stripMention(rawText, botRef.botUsername),
      senderId,
      senderName,
      role,
      isDm: false,
      isNewThread: !bound,
      contextBlock: [ring, team].filter(Boolean).join('\n') || undefined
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
      return { kind: 'ignore' }
    }
    if (!(await this.deps.claimOwner?.(botRef.telegramBotId, from, msg.text))) {
      return { kind: 'ignore' }
    }
    return {
      kind: 'notice',
      botRef,
      chatId: msg.chat.id,
      text: `Hi ${displayNameOf(from)}! Send me a message anytime to ask ${bot.name}.`
    }
  }

  private authorize(botRef: TelegramBotRef, bot: Bot, senderId: string) {
    if (botRef.ownerUserId && senderId === botRef.ownerUserId) {
      return 'owner' as const
    }
    // A grant is one Telegram bot's: one with no link id applies to none.
    const ok = bot.members.some(
      (m) =>
        botMemberSource(m) === 'telegram' &&
        m.id === senderId &&
        m.workspaceId === botRef.telegramBotId
    )
    return ok ? ('member' as const) : null
  }

  private maybeUnauth(
    botRef: TelegramBotRef,
    bot: Bot,
    msg: TelegramMessage,
    senderId: string,
    now: number,
    threadId?: number
  ): TelegramRouteDecision {
    const key = `${botRef.telegramBotId}:${msg.chat.id}:${senderId}`
    if ((this.noticeAt.get(key) ?? -Infinity) + UNAUTH_COOLDOWN_MS > now) {
      return { kind: 'ignore' }
    }
    this.noticeAt.set(key, now)
    return {
      kind: 'notice',
      botRef,
      chatId: msg.chat.id,
      chatType: msg.chat.type,
      messageThreadId: threadId,
      replyToMessageId: msg.message_id,
      text: `Only the owner or invited people can ask ${bot.name}.`
    }
  }
}
