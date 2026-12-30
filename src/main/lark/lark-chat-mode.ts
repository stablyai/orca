// Connection-scoped normal-group verification (live positive checks, bounded negative cache)
// and bounded-retry eligibility helper for Feishu/Lark main-chat regex triggers.
import type { Bot } from '#shared/bot-types'
import { matchesBotLarkGroupRegex } from '#shared/lark/lark-group-regex-rules'
import type { InboundMessage, LocalConnectorAdmission } from '../local-connectors/admission'
import { localGroupAllowed, localSenderRole } from '../local-connectors/sender-role'
import type { LarkAppCredential } from './lark-credential-store'
import {
  asLarkRecord,
  asLarkString,
  isLarkTransientError,
  type LarkRawRecord
} from './lark-http-transport'
import { findLarkPersonName } from './lark-identity-lookup'
import { isLarkAddressedToOther, larkConversationExternalId } from './lark-message-text'
import { larkConnectionNow, larkStillBound } from './lark-role-now'
import type { LarkRoutedMessage, LarkRouterDeps } from './lark-router-types'
import type { LarkThreadRecord } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

// Negative-only cache TTL: positive normal-group checks always query live to eliminate stale-conversion wakes.
const NEGATIVE_CACHE_TTL_MS = 30_000
const MAX_NEGATIVE_ENTRIES_PER_CLIENT = 500
const DEFAULT_CHAT_MODE_RETRY_DELAYS_MS: readonly number[] = [500, 1_500]

export type LarkNormalGroupCheck = 'normal' | 'not_normal' | 'transient_error' | 'invalidated'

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

function sleepUnref(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms))
    timer.unref?.()
  })
}

export type LarkGroupRegexResolveInput = {
  deps: Pick<
    LarkRouterDeps,
    'getApp' | 'getBot' | 'getClient' | 'isNormalGroup' | 'chatModeRetryDelaysMs'
  >
  chatModes?: LarkChatModeCache
  now?: () => number
  receivedBy: LarkAppCredential
  initial?: { app: LarkAppCredential; bot: Bot; mentionedBot: boolean }
  event: LarkInboundMessageEvent
  author: { id: string; fromBot: boolean }
  text: string | null
  hasAttachment: boolean
  isGroup: boolean
  thread: LarkThreadRecord | null
}

function isEligibleRegexState(
  app: LarkAppCredential,
  bot: Bot,
  event: LarkInboundMessageEvent,
  authorId: string,
  text: string
): boolean {
  const mentionedBot = Boolean(
    app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
  )
  if (mentionedBot || bot.paused) {
    return false
  }
  const authorized =
    localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, authorId) !== null ||
    localGroupAllowed(bot, 'lark', app.appId, event.chatId)
  return authorized && matchesBotLarkGroupRegex(bot, app.appId, event.chatId, text)
}

/** Checks normal-group mode with bounded in-process retries on transient REST errors, re-verifying auth/rule/connection each attempt. */
async function confirmNormalGroupWithRetries(
  deps: LarkGroupRegexResolveInput['deps'],
  receivedBy: LarkAppCredential,
  event: LarkInboundMessageEvent,
  authorId: string,
  text: string
): Promise<{ app: LarkAppCredential; bot: Bot } | null> {
  const delays = deps.chatModeRetryDelaysMs ?? DEFAULT_CHAT_MODE_RETRY_DELAYS_MS
  const check = deps.isNormalGroup
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    if (attempt > 0) {
      await sleepUnref(delays[attempt - 1]!)
    }
    const current = larkConnectionNow(deps, receivedBy)
    if (!current || !isEligibleRegexState(current.app, current.bot, event, authorId, text)) {
      return null
    }
    if (!check) {
      return current
    }
    const result = await check(current.app.appId, event.chatId)
    if (result === true || result === 'normal') {
      const latest = larkConnectionNow(deps, receivedBy)
      return latest && isEligibleRegexState(latest.app, latest.bot, event, authorId, text)
        ? latest
        : null
    }
    if (result !== 'transient_error') {
      return null
    }
  }
  console.warn(
    '[lark] chat mode lookup failed transiently after bounded retries; skipping regex trigger',
    { appId: receivedBy.appId, chatId: event.chatId }
  )
  return null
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
  const now = input.initial ?? larkConnectionNow(deps, receivedBy)
  if (!now) {
    return null
  }
  let { app, bot } = now
  let mentionedBot =
    input.initial?.mentionedBot ??
    Boolean(app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId))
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
    isEligibleRegexState(app, bot, event, author.id, text!)
  ) {
    const checkMode = (appId: string, chatId: string) =>
      input.chatModes!.checkNormalGroup(deps.getClient!, appId, chatId, input.now)
    const isNormalGroup =
      deps.isNormalGroup ?? (deps.getClient && input.chatModes ? checkMode : undefined)
    const confirmed = await confirmNormalGroupWithRetries(
      { ...deps, isNormalGroup },
      receivedBy,
      event,
      author.id,
      text!
    )
    if (confirmed) {
      ;({ app, bot } = confirmed)
      mentionedBot = false
      regexTriggered = true
    } else {
      const latest = larkConnectionNow(deps, receivedBy)
      if (!latest) {
        return null
      }
      ;({ app, bot } = latest)
      mentionedBot = Boolean(
        app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
      )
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

/** Routes an ignored unmentioned group message via normal-group regex trigger or hands off to unasked triggers. */
export async function routeUnaskedOrRegexLarkGroup(input: {
  deps: LarkRouterDeps
  admission: Pick<LocalConnectorAdmission, 'evaluateThread'>
  chatModes: LarkChatModeCache
  now: () => number
  receivedBy: LarkAppCredential
  initial: { app: LarkAppCredential; bot: Bot; mentionedBot: boolean }
  event: LarkInboundMessageEvent
  author: { id: string; fromBot: boolean }
  text: string | null
  hasAttachments: boolean
  thread: LarkThreadRecord | null
  onQueued?: () => void
  passOnUnasked: (
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent,
    text: string | null,
    hasAttachments: boolean
  ) => Promise<void>
}): Promise<void> {
  const { deps, admission, event, author, text, hasAttachments, onQueued, passOnUnasked } = input
  const mentions = (app: LarkAppCredential) =>
    Boolean(app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId))
  const passIfCurrent = async (candidate: { app: LarkAppCredential; bot: Bot }) => {
    const current = larkConnectionNow(deps, candidate.app)
    if (
      current &&
      current.bot.id === candidate.bot.id &&
      !mentions(current.app) &&
      !author.fromBot &&
      !event.writtenFor &&
      Boolean(author.id) &&
      author.id !== current.app.botOpenId
    ) {
      await passOnUnasked(current.app, current.bot, event, text, hasAttachments)
    }
  }
  const live = await resolveLarkGroupRegexTrigger({
    deps,
    chatModes: input.chatModes,
    now: input.now,
    receivedBy: input.receivedBy,
    initial: input.initial,
    event,
    author,
    text,
    hasAttachment: hasAttachments,
    isGroup: true,
    thread: input.thread
  })
  if (!live) {
    return
  }
  if (!live.regexTriggered) {
    await passIfCurrent(live)
    return
  }
  const decision = await admission.evaluateThread(live.bot, live.app.ownerOpenId, live.inbound)
  if (!larkStillBound(deps, live)) {
    return
  }
  if (decision.kind !== 'admit') {
    if (decision.kind === 'ignore' && !decision.muted) {
      await passIfCurrent(live)
    }
    return
  }
  if ((await deps.isMessageGone?.(event)) || !larkStillBound(deps, live)) {
    return
  }
  try {
    const routed: LarkRoutedMessage = {
      app: live.app,
      bot: live.bot,
      event,
      senderName:
        findLarkPersonName(live.app.appId, author.id, {
          app: live.app,
          bots: [live.bot],
          stateStore: deps.stateStore
        }) ?? undefined,
      text: text ?? '',
      role: decision.role,
      isGroup: true,
      regexTriggered: true,
      teammateContext: [],
      ...(onQueued ? { onQueued } : {})
    }
    if (!(await deps.answeredByTyping?.(routed))) {
      if (!larkStillBound(deps, live)) {
        return
      }
      routed.teammateContext = decision.takeTeammateContext()
      await deps.onAuthorizedMessage(routed)
    }
  } catch (error) {
    decision.restoreTeammateContext()
    throw error
  }
}

type ClientChatModeState = {
  notNormalAt: Map<string, number>
  inFlight: Map<string, Promise<LarkNormalGroupCheck>>
}

/**
 * Verifies normal-group chat mode per live LarkRestClient instance:
 * - Positive (`normal`) results are NEVER cached so in-place normal -> topic conversions block immediately.
 * - Confirmed non-normal chats (`topic` / `p2p` / `thread`) are negative-cached briefly (30s) per client.
 * - Concurrent checks on the same live client and chat coalesce; client replacement or clearApp isolates epochs.
 */
export class LarkChatModeCache {
  private readonly byClient = new WeakMap<LarkChatModeClient, ClientChatModeState>()
  private readonly appEpochs = new Map<string, number>()
  private globalEpoch = 0

  async checkNormalGroup(
    getClient: (appId: string) => LarkChatModeClient | null,
    appId: string,
    chatId: string,
    nowFn: () => number = Date.now
  ): Promise<LarkNormalGroupCheck> {
    const client = getClient(appId)
    if (!client) {
      return 'transient_error'
    }
    const state = this.stateFor(client)
    const deniedAt = state.notNormalAt.get(chatId)
    const now = nowFn()
    if (deniedAt !== undefined && now - deniedAt < NEGATIVE_CACHE_TTL_MS) {
      return 'not_normal'
    }
    if (deniedAt !== undefined) {
      state.notNormalAt.delete(chatId)
    }
    const active = state.inFlight.get(chatId)
    if (active) {
      return active
    }
    const startGlobal = this.globalEpoch
    const startApp = this.appEpochs.get(appId) ?? 0
    const isStillCurrent = (): boolean =>
      this.globalEpoch === startGlobal &&
      (this.appEpochs.get(appId) ?? 0) === startApp &&
      getClient(appId) === client
    const request = client
      .authedGet(`/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`)
      .then((res): LarkNormalGroupCheck => {
        if (!isStillCurrent()) {
          return 'invalidated'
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
          state.notNormalAt.delete(chatId)
          return 'normal'
        }
        if (isConfirmedNonNormalMetadata(meta)) {
          this.rememberNotNormal(state, chatId, nowFn())
        }
        return 'not_normal'
      })
      .catch((error: unknown): LarkNormalGroupCheck => {
        if (!isStillCurrent()) {
          return 'invalidated'
        }
        return isLarkTransientError(error) ? 'transient_error' : 'not_normal'
      })
      .finally(() => {
        if (state.inFlight.get(chatId) === request) {
          state.inFlight.delete(chatId)
        }
      })
    state.inFlight.set(chatId, request)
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
  }

  clear(): void {
    this.globalEpoch += 1
  }

  private stateFor(client: LarkChatModeClient): ClientChatModeState {
    let state = this.byClient.get(client)
    if (!state) {
      state = { notNormalAt: new Map(), inFlight: new Map() }
      this.byClient.set(client, state)
    }
    return state
  }

  private rememberNotNormal(state: ClientChatModeState, chatId: string, cachedAt: number): void {
    state.notNormalAt.delete(chatId)
    state.notNormalAt.set(chatId, cachedAt)
    while (state.notNormalAt.size > MAX_NEGATIVE_ENTRIES_PER_CLIENT) {
      const oldest = state.notNormalAt.keys().next().value
      if (oldest === undefined) {
        break
      }
      state.notNormalAt.delete(oldest)
    }
  }
}
