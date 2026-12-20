// Thin REST helpers, host/app resolution, ownership verification, and waking-thread checks for `orca lark`.
import { botLarkApps, type Bot, type BotLarkLink } from '../../shared/bot-types'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { LocalChatActionRuntime } from '../local-connectors/chat-actions'
import type { LarkHostService } from './lark-host-service'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import { parseLarkConversationExternalId, parseLarkOwnerOpenIdContainer } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import { decodeLarkMentions } from './lark-ws-events'
import { parseLarkRef, type ParsedLarkRef } from './lark-action-refs'

const enc = encodeURIComponent

export type LarkReactionRecord = {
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

/** Lists reactions on a message so `--remove` can locate this bot's own reaction_id. */
export async function listLarkReactions(
  client: Pick<LarkRestClient, 'authedGet'>,
  messageId: string,
  emojiType?: string
): Promise<LarkReactionRecord[]> {
  const q = new URLSearchParams({
    ...(emojiType ? { reaction_type: emojiType } : {}),
    page_size: '50'
  }).toString()
  const res = await client.authedGet(`/open-apis/im/v1/messages/${enc(messageId)}/reactions?${q}`)
  const items = asLarkRecord(res.data)?.items
  if (!Array.isArray(items)) {
    return []
  }
  const out: LarkReactionRecord[] = []
  for (const raw of items) {
    const rec = asLarkRecord(raw)
    const reactionId = asLarkString(rec?.reaction_id)
    const operator = asLarkRecord(rec?.operator)
    const reaction = asLarkRecord(rec?.reaction_type)
    if (reactionId) {
      out.push({
        reactionId,
        emojiType: asLarkString(reaction?.emoji_type) ?? '',
        operatorId: asLarkString(operator?.operator_id) ?? '',
        operatorType: asLarkString(operator?.operator_type) ?? ''
      })
    }
  }
  return out
}

export type LarkActionHost = Pick<LarkHostService, 'getRestClient' | 'stateStore' | 'listAppStates'>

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
export async function resolveLarkHost(
  runtime: LocalChatActionRuntime
): Promise<LarkActionHost | null> {
  const candidate =
    runtime.larkHost ?? (await runtime.larkHostLifecycle?.startIfConfigured().catch(() => null))
  return isLarkActionHost(candidate) ? candidate : null
}

/** Checks that `appId` belongs to `bot` and returns its live REST client. */
export function resolveBotLarkClient(
  host: LarkActionHost,
  bot: Bot,
  appId: string
): { app: BotLarkLink; client: LarkRestClient } | { error: string } {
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
  return { app, client }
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
  return msg.senderId === appId || (Boolean(botOpenId) && msg.senderId === botOpenId)
}

/** Fast synchronous waking-target match on a parsed Lark ref (before any network call). */
export function matchesLarkWakingRef(
  ref: string,
  wakingTarget: ReplyTarget,
  stateStore?: Pick<LarkHostService['stateStore'], 'findThread'>
): boolean {
  if (wakingTarget.key.source !== 'lark') {
    return false
  }
  const waking = parseLarkConversationExternalId(wakingTarget.key.externalId)
  const parsed = parseLarkRef(ref)
  if (!waking || !parsed || parsed.appId !== waking.appId) {
    return false
  }
  return matchesParsedWaking(parsed, waking.containerId, stateStore, waking.appId)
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
  if (thread) {
    if (dest.kind === 'thread') {
      return dest.threadId === thread.threadId
    }
    if (dest.kind === 'message') {
      if (dest.threadId === thread.threadId || dest.messageId === thread.rootMessageId) {
        return true
      }
      if (fetchedMessage) {
        return (
          fetchedMessage.threadId === thread.threadId ||
          fetchedMessage.rootId === thread.rootMessageId
        )
      }
    }
    return false
  }
  // Waking target is a 1:1 DM or non-thread chat container.
  if (dest.kind === 'chat') {
    return dest.chatId === wakingContainerId
  }
  if (dest.kind === 'message') {
    return dest.chatId === wakingContainerId || fetchedMessage?.chatId === wakingContainerId
  }
  return false
}
