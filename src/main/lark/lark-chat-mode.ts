// Bounded TTL cache confirming whether a Feishu/Lark group is a normal group (not a topic group),
// plus the pure eligibility helper for main-chat regex triggers.
import type { Bot } from '#shared/bot-types'
import { matchesBotLarkGroupRegex } from '#shared/lark/lark-group-regex-rules'
import type { InboundMessage } from '../local-connectors/admission'
import { localGroupAllowed, localSenderRole } from '../local-connectors/sender-role'
import type { LarkAppCredential } from './lark-credential-store'
import {
  asLarkRecord,
  asLarkString,
  isLarkTransientError,
  type LarkRawRecord
} from './lark-http-transport'
import { isLarkAddressedToOther, larkConversationExternalId } from './lark-message-text'
import { larkConnectionNow } from './lark-role-now'
import type { LarkRouterDeps } from './lark-router-types'
import type { LarkThreadRecord } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

// Short freshness window so in-place normal -> topic group conversions take effect quickly.
const CHAT_MODE_TTL_MS = 30_000
const MAX_CACHE_ENTRIES = 500

export type LarkNormalGroupCheck = 'normal' | 'not_normal' | 'transient_error'

type CachedChatMode = {
  normalGroup: boolean
  cachedAt: number
}

export type LarkChatModeClient = {
  authedGet: (path: string) => Promise<LarkRawRecord>
}

export type LarkChatModeMeta = {
  chatMode?: string
  groupMessageType?: string
}

/** Positively confirms a normal flat group; rejects missing/unknown metadata, topic, p2p, and thread layout. */
export function isNormalLarkGroupMetadata(meta: LarkChatModeMeta | null): boolean {
  if (!meta) {
    return false
  }
  const mode = meta.chatMode?.trim().toLowerCase()
  const messageType = meta.groupMessageType?.trim().toLowerCase()
  return mode === 'group' && messageType === 'chat'
}

function isConfirmedNonNormalMetadata(meta: LarkChatModeMeta): boolean {
  const mode = meta.chatMode?.trim().toLowerCase()
  const messageType = meta.groupMessageType?.trim().toLowerCase()
  return mode === 'topic' || mode === 'p2p' || messageType === 'thread'
}

export type LarkGroupRegexResolveInput = {
  deps: Pick<LarkRouterDeps, 'stateStore' | 'getApp' | 'getBot' | 'isNormalGroup'>
  receivedBy: LarkAppCredential
  event: LarkInboundMessageEvent
  author: { id: string; fromBot: boolean }
  text: string | null
  hasAttachment: boolean
  isGroup: boolean
  thread: LarkThreadRecord | null
}

/** Resolves connection, mention/regex trigger state, and admission input for one inbound Lark event. */
export async function resolveLarkGroupRegexTrigger(input: LarkGroupRegexResolveInput): Promise<{
  app: NonNullable<ReturnType<LarkRouterDeps['getApp']>>
  bot: Bot
  mentionedBot: boolean
  regexTriggered: boolean
  inbound: InboundMessage
} | null> {
  const { deps, receivedBy, event, author, text, hasAttachment, isGroup, thread } = input
  const now = larkConnectionNow(deps, receivedBy)
  if (!now) {
    return null
  }
  let { app, bot } = now
  let mentionedBot = Boolean(
    app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
  )
  let regexTriggered = false
  if (
    isGroup &&
    !mentionedBot &&
    !thread &&
    !event.threadId &&
    !author.fromBot &&
    !event.writtenFor &&
    (event.msgType === 'text' || event.msgType === 'post') &&
    Boolean(text) &&
    !bot.paused
  ) {
    const authorized =
      localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, author.id) !== null ||
      localGroupAllowed(bot, 'lark', app.appId, event.chatId)
    if (authorized && matchesBotLarkGroupRegex(bot, app.appId, event.chatId, text!)) {
      if (deps.isNormalGroup) {
        const modeCheck = await deps.isNormalGroup(app.appId, event.chatId)
        if (modeCheck === 'transient_error') {
          // Release seen mark before any side effects so a later redelivery can be retried after REST recovers.
          deps.stateStore.forgetSeenMessage(app.appId, event.messageId)
          return null
        }
        if (modeCheck === false || modeCheck === 'not_normal') {
          return null
        }
      }
      // Re-read after awaiting chat mode in case the rule, pause state, or connection changed.
      const latest = larkConnectionNow(deps, receivedBy)
      if (!latest) {
        return null
      }
      ;({ app, bot } = latest)
      mentionedBot = Boolean(
        app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
      )
      regexTriggered =
        !mentionedBot &&
        !bot.paused &&
        matchesBotLarkGroupRegex(bot, app.appId, event.chatId, text!)
    }
  }
  const muteThreadId = isGroup ? (thread?.threadId ?? event.threadId ?? event.rootId) : undefined
  return {
    app,
    bot,
    mentionedBot,
    regexTriggered,
    inbound: {
      accountId: app.appId,
      botSenderId: app.botOpenId,
      place: {
        kind: isGroup ? 'group' : 'dm',
        chatId: event.chatId,
        threadId: thread?.threadId,
        externalId: muteThreadId ? larkConversationExternalId(app.appId, muteThreadId) : undefined
      },
      author,
      text,
      hasContent: text !== null || hasAttachment,
      mentioned: mentionedBot,
      ...(regexTriggered ? { regexTriggered: true } : {}),
      addressedToOther: isGroup && isLarkAddressedToOther(event.mentions, app.botOpenId),
      bufferTeammate: Boolean(thread),
      conversationId: thread?.rootMessageId ?? event.rootId ?? event.messageId,
      writtenFor: event.writtenFor?.openId
    }
  }
}

export class LarkChatModeCache {
  private readonly entries = new Map<string, CachedChatMode>()
  private readonly inFlight = new Map<string, Promise<LarkNormalGroupCheck>>()
  private readonly appEpochs = new Map<string, number>()
  private globalEpoch = 0

  async checkNormalGroup(
    getClient: (appId: string) => LarkChatModeClient | null,
    appId: string,
    chatId: string,
    nowFn: () => number = Date.now
  ): Promise<LarkNormalGroupCheck> {
    const key = `${appId}:${chatId}`
    const cached = this.entries.get(key)
    const now = nowFn()
    if (cached && now - cached.cachedAt < CHAT_MODE_TTL_MS) {
      return cached.normalGroup ? 'normal' : 'not_normal'
    }
    const active = this.inFlight.get(key)
    if (active) {
      return active
    }
    const client = getClient(appId)
    if (!client) {
      return 'transient_error'
    }
    const startGlobal = this.globalEpoch
    const startApp = this.appEpochs.get(appId) ?? 0
    const isStillCurrent = (): boolean =>
      this.globalEpoch === startGlobal && (this.appEpochs.get(appId) ?? 0) === startApp
    const request = client
      .authedGet(`/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`)
      .then((res): LarkNormalGroupCheck => {
        if (!isStillCurrent()) {
          return 'transient_error'
        }
        const data = asLarkRecord(res.data)
        if (!data) {
          return 'not_normal'
        }
        const meta: LarkChatModeMeta = {
          chatMode: asLarkString(data.chat_mode),
          groupMessageType: asLarkString(data.group_message_type)
        }
        if (isNormalLarkGroupMetadata(meta)) {
          this.remember(key, { normalGroup: true, cachedAt: nowFn() })
          return 'normal'
        }
        if (isConfirmedNonNormalMetadata(meta)) {
          this.remember(key, { normalGroup: false, cachedAt: nowFn() })
        }
        return 'not_normal'
      })
      .catch((error: unknown): LarkNormalGroupCheck => {
        if (!isStillCurrent() || isLarkTransientError(error)) {
          return 'transient_error'
        }
        return 'not_normal'
      })
      .finally(() => {
        if (this.inFlight.get(key) === request) {
          this.inFlight.delete(key)
        }
      })
    this.inFlight.set(key, request)
    return request
  }

  async isNormalGroup(
    getClient: (appId: string) => LarkChatModeClient | null,
    appId: string,
    chatId: string,
    nowFn: () => number = Date.now
  ): Promise<boolean> {
    return (await this.checkNormalGroup(getClient, appId, chatId, nowFn)) === 'normal'
  }

  clearApp(appId: string): void {
    this.appEpochs.set(appId, (this.appEpochs.get(appId) ?? 0) + 1)
    const prefix = `${appId}:`
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key)
      }
    }
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key)
      }
    }
  }

  clear(): void {
    this.globalEpoch += 1
    this.entries.clear()
    this.inFlight.clear()
  }

  private remember(key: string, value: CachedChatMode): void {
    this.entries.delete(key)
    this.entries.set(key, value)
    while (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.entries.delete(oldest)
    }
  }
}
