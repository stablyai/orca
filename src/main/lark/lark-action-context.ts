// Thin REST helpers, host/app resolution, ownership verification, and waking-thread checks for `orca lark`.
import { botLarkApps, type Bot, type BotLarkLink } from '#shared/bot-types'
import { larkAppOfKey } from '#shared/connector-bot-lark-contract'
import {
  abortedLocalAction,
  resolveLocalActionHost,
  type LocalChatActionRuntime
} from '../local-connectors/chat-actions'
import type { LarkHostService } from './lark-host-service'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import { parseLarkOwnerOpenIdContainer } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkChatMembersLookupOptions } from './lark-chat-members'
import { decodeLarkMentions } from './lark-ws-events'
import type { ParsedLarkRef } from './lark-action-refs'

const enc = encodeURIComponent

type LarkReactionRecord = {
  reactionId: string
  emojiType: string
  operatorId: string
  operatorType: string
}

/** Fetches one message via GET /open-apis/im/v1/messages/:id for ownership and thread checks. */
export async function getLarkMessage(
  client: Pick<LarkRestClient, 'authedGet'>,
  messageId: string
): Promise<LarkListedMessage | null> {
  const res = await client.authedGet(`/open-apis/im/v1/messages/${enc(messageId)}`)
  const items = asLarkRecord(res.data)?.items
  const rec = Array.isArray(items) ? asLarkRecord(items[0]) : asLarkRecord(res.data)
  const id = asLarkString(rec?.message_id)
  if (!rec || !id) {
    return null
  }
  const sender = asLarkRecord(rec.sender)
  const mentions = decodeLarkMentions(rec.mentions)
  return {
    messageId: id,
    rootId: asLarkString(rec.root_id),
    parentId: asLarkString(rec.parent_id),
    threadId: asLarkString(rec.thread_id),
    chatId: asLarkString(rec.chat_id),
    msgType: asLarkString(rec.msg_type) ?? 'text',
    createTime: asLarkString(rec.create_time),
    ...(rec.deleted === true ? { deleted: true } : {}),
    senderId: asLarkString(sender?.id),
    senderType: asLarkString(sender?.sender_type),
    bodyContent: asLarkString(asLarkRecord(rec.body)?.content),
    ...(mentions.length > 0 ? { mentions } : {})
  }
}

/** Updates a plain text/post message via PUT /open-apis/im/v1/messages/:id. */
export async function updateLarkMessage(
  client: Pick<LarkRestClient, 'authedPut'>,
  messageId: string,
  msgType: 'text' | 'post',
  content: string | Record<string, unknown>
): Promise<void> {
  await client.authedPut(`/open-apis/im/v1/messages/${enc(messageId)}`, {
    msg_type: msgType,
    content: typeof content === 'string' ? content : JSON.stringify(content)
  })
}

const MAX_REACTION_PAGES = 20

export const abortedLarkAction = abortedLocalAction

/** Lists reactions on a message across pages so `--remove` can locate this bot's own reaction_id. */
export async function listLarkReactions(
  client: Pick<LarkRestClient, 'authedGet'>,
  messageId: string,
  emojiType?: string,
  stopWhen?: (record: LarkReactionRecord) => boolean
): Promise<{ reactions: LarkReactionRecord[]; complete: boolean }> {
  const reactions: LarkReactionRecord[] = []
  const seenTokens = new Set<string>()
  let pageToken: string | undefined
  for (let page = 0; page < MAX_REACTION_PAGES; page += 1) {
    const q = new URLSearchParams({
      ...(emojiType ? { reaction_type: emojiType } : {}),
      ...(pageToken ? { page_token: pageToken } : {}),
      page_size: '50'
    }).toString()
    const res = await client.authedGet(`/open-apis/im/v1/messages/${enc(messageId)}/reactions?${q}`)
    const data = asLarkRecord(res.data)
    const items = data?.items
    if (Array.isArray(items)) {
      for (const raw of items) {
        const rec = asLarkRecord(raw)
        const reactionId = asLarkString(rec?.reaction_id)
        const operator = asLarkRecord(rec?.operator)
        const reaction = asLarkRecord(rec?.reaction_type)
        if (reactionId) {
          const entry: LarkReactionRecord = {
            reactionId,
            emojiType: asLarkString(reaction?.emoji_type) ?? '',
            operatorId: asLarkString(operator?.operator_id) ?? '',
            operatorType: asLarkString(operator?.operator_type) ?? ''
          }
          reactions.push(entry)
          if (stopWhen?.(entry)) {
            return { reactions, complete: true }
          }
        }
      }
    }
    if (data?.has_more !== true) {
      return { reactions, complete: true }
    }
    const nextToken = asLarkString(data.page_token)
    if (!nextToken || seenTokens.has(nextToken)) {
      return { reactions, complete: false }
    }
    seenTokens.add(nextToken)
    pageToken = nextToken
  }
  return { reactions, complete: false }
}

export type LarkActionHost = Pick<
  LarkHostService,
  'getRestClient' | 'stateStore' | 'listAppStates'
> & {
  readonly bridge?: { readonly replyInThreadDisabled?: Set<string> }
  /** Tests shorten the backoff between member-list retries. */
  readonly mentionRetry?: LarkChatMembersLookupOptions
}

function isLarkActionHost(value: unknown): value is LarkActionHost {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getRestClient' in value &&
    typeof value.getRestClient === 'function' &&
    'stateStore' in value &&
    'listAppStates' in value &&
    typeof value.listAppStates === 'function'
  )
}

/** Resolves the running LarkHostService (starting it lazily if configured on this host). */
export function resolveLarkHost(runtime: LocalChatActionRuntime): Promise<LarkActionHost | null> {
  return resolveLocalActionHost(
    runtime.parts.bots.larkHost,
    runtime.parts.bots.larkHostLifecycle,
    isLarkActionHost
  )
}

/** Checks that `appId` belongs to `bot` and returns its live REST client and bot open_id. */
export async function resolveBotLarkClient(
  host: LarkActionHost,
  bot: Bot,
  appId: string
): Promise<{ app: BotLarkLink; client: LarkRestClient; botOpenId?: string } | { error: string }> {
  const app = botLarkApps(bot).find((entry) => entry.appId === appId)
  if (!app) {
    return { error: "That Feishu / Lark app isn't connected to this bot. Nothing sent." }
  }
  const client = host.getRestClient(appId)
  if (!client) {
    return {
      error:
        "This bot's Feishu / Lark connection isn't ready right now. Check Feishu / Lark settings and try again. Nothing sent."
    }
  }
  const states = await host.listAppStates(bot.id).catch(() => [])
  const botOpenId = states.find((s) => s.appId === appId)?.botOpenId
  return { app, client, botOpenId }
}

/** True only when the message was sent by this bot's own Feishu app. */
export function isOwnLarkMessage(
  msg: Pick<LarkListedMessage, 'senderId' | 'senderType'>,
  appId: string,
  botOpenId?: string
): boolean {
  if (msg.senderType && msg.senderType !== 'app') {
    return false
  }
  if (!msg.senderId) {
    return false
  }
  // Read directly, the id is the server's own; through the client it is Orca's.
  const sameApp = msg.senderId === appId || msg.senderId === larkAppOfKey(appId).appId
  return sameApp || (Boolean(botOpenId) && msg.senderId === botOpenId)
}

/** Checks whether a resolved Lark destination targets the exact conversation/thread that woke this run. */
export function matchesParsedWaking(
  dest: ParsedLarkRef,
  wakingContainerId: string,
  stateStore?: Pick<LarkHostService['stateStore'], 'findThread'>,
  appId?: string,
  fetchedMessage?: LarkListedMessage | null
): boolean {
  const wakingOwner = parseLarkOwnerOpenIdContainer(wakingContainerId)
  if (wakingOwner) {
    return dest.kind === 'user' && dest.openId === wakingOwner
  }
  const thread = appId ? stateStore?.findThread(appId, { threadId: wakingContainerId }) : null
  const wakingThreadId =
    thread?.threadId ?? (wakingContainerId.startsWith('omt_') ? wakingContainerId : undefined)
  if (wakingThreadId) {
    if (dest.kind === 'thread') {
      // A thread opened on a chain's question is known only by that message.
      return (
        dest.threadId === wakingThreadId ||
        (!!fetchedMessage && fetchedMessage.messageId === wakingThreadId)
      )
    }
    if (dest.kind === 'message') {
      if (
        dest.threadId === wakingThreadId ||
        (thread?.rootMessageId !== undefined && dest.messageId === thread.rootMessageId)
      ) {
        return true
      }
      if (fetchedMessage) {
        return (
          fetchedMessage.threadId === wakingThreadId ||
          (thread?.rootMessageId !== undefined && fetchedMessage.rootId === thread.rootMessageId)
        )
      }
    }
    return false
  }
  // Waking target is a 1:1 DM or non-thread chat container.
  if (dest.kind === 'chat') {
    return dest.chatId === wakingContainerId
  }
  if (dest.kind === 'thread') {
    return dest.chatId === wakingContainerId || fetchedMessage?.chatId === wakingContainerId
  }
  if (dest.kind === 'message') {
    return dest.chatId === wakingContainerId || fetchedMessage?.chatId === wakingContainerId
  }
  return false
}
