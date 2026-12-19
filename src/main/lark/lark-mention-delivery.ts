// Chat actor caching and outbound native-mention text delivery for Feishu/Lark group replies.
import { deliverLarkMessage, type LarkDeliveryTarget } from './lark-bridge-delivery'
import { isLarkQuotaExceededError } from './lark-http-transport'
import {
  formatLarkNativeMentions,
  prepareMentionTextDelivery,
  type FormattedLarkMentions
} from './lark-mentions'
import type { LarkChatActor, LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { recordLarkSentReply } from './lark-topic-history'

const CHAT_ACTORS_TTL_MS = 60_000
const MAX_CACHED_CHATS = 200
const MAX_ACTOR_PAGES = 5

export type LarkGroupMentionResolver = (
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  markdown: string
) => Promise<FormattedLarkMentions>

export type LarkGroupMentionResolverHandle = {
  resolve: LarkGroupMentionResolver
  clearApp: (appId: string) => void
  clear: () => void
}

async function fetchChatActors(client: LarkRestClient, chatId: string): Promise<LarkChatActor[]> {
  if (typeof client.listChatMembersWithBots !== 'function') {
    return []
  }
  const byId = new Map<string, LarkChatActor>()
  let pageToken: string | undefined
  let incomplete = false
  for (let page = 0; page < MAX_ACTOR_PAGES; page += 1) {
    const res = await client.listChatMembersWithBots(chatId, { pageSize: 100, pageToken })
    if (res.truncated) {
      return []
    }
    for (const actor of res.items) {
      byId.set(actor.openId, actor)
    }
    if (!res.hasMore || !res.pageToken) {
      incomplete = false
      break
    }
    incomplete = true
    pageToken = res.pageToken
  }
  // Never guess name uniqueness when the chat roster exceeds the page ceiling.
  return incomplete ? [] : [...byId.values()]
}

/** Short-lived per-(appId, chatId) cache of users and bots for resolving outbound `@Name` mentions. */
export class LarkChatActorCache {
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly entries = new Map<string, { at: number; actors: Promise<LarkChatActor[]> }>()

  constructor(options: { now?: () => number; ttlMs?: number } = {}) {
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? CHAT_ACTORS_TTL_MS
  }

  get(client: LarkRestClient, appId: string, chatId: string): Promise<LarkChatActor[]> {
    const key = `${appId}:${chatId}`
    const now = this.now()
    const cached = this.entries.get(key)
    if (cached && now - cached.at < this.ttlMs) {
      return cached.actors
    }
    // Failed lookups are evicted so the next reply retries without blocking outbound delivery.
    const pending = fetchChatActors(client, chatId).catch((error: unknown) => {
      if (this.entries.get(key)?.actors === pending) {
        this.entries.delete(key)
      }
      if (isLarkQuotaExceededError(error)) {
        throw error
      }
      return []
    })
    if (this.entries.size >= MAX_CACHED_CHATS && !this.entries.has(key)) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey)
      }
    }
    this.entries.set(key, { at: now, actors: pending })
    return pending
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key)
      }
    }
  }

  clear(): void {
    this.entries.clear()
  }
}

export function createLarkGroupMentionResolver(options: {
  now?: () => number
  getBotOpenIdForApp?: (appId: string) => string | undefined
}): LarkGroupMentionResolverHandle {
  const cache = new LarkChatActorCache({ now: options.now })
  return {
    resolve: async (client, target, markdown) => {
      const actors = await cache.get(client, target.appId, target.chatId)
      return formatLarkNativeMentions(markdown, actors, {
        selfOpenId: options.getBotOpenIdForApp?.(target.appId),
        selfAppId: target.appId
      })
    },
    clearApp: (appId) => cache.clearApp(appId),
    clear: () => cache.clear()
  }
}

/** Delivers a group answer with native `<at>` mentions as `msg_type: 'text'` (plus `reply.md` if >24 KB). */
export async function deliverLarkMentionText(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  originalMarkdown: string,
  formattedText: string,
  options: {
    replyInThreadDisabled: Set<string>
    uuid?: string
    resolvedTags?: readonly string[]
    onMessageSent?: () => void
  }
): Promise<string | undefined> {
  const delivery = prepareMentionTextDelivery({
    originalMarkdown,
    formattedText,
    resolvedTags: options.resolvedTags
  })
  if (delivery.mode === 'text') {
    const sent = await deliverLarkMessage(
      client,
      target,
      'text',
      { text: delivery.text },
      { replyInThreadDisabled: options.replyInThreadDisabled, uuid: options.uuid }
    )
    options.onMessageSent?.()
    return sent.messageId || undefined
  }
  const uploaded = await client.uploadFile({
    fileName: delivery.fileName,
    fileType: 'stream',
    bytes: delivery.fileBytes
  })
  if (!uploaded.fileKey) {
    throw new Error('Lark file upload returned no file key')
  }
  let firstSentId: string | undefined
  for (const [index, previewText] of delivery.previewTexts.entries()) {
    const sent = await deliverLarkMessage(
      client,
      target,
      'text',
      { text: previewText },
      {
        replyInThreadDisabled: options.replyInThreadDisabled,
        uuid: options.uuid
          ? index === 0
            ? `${options.uuid}:text`
            : `${options.uuid}:text:${index}`
          : undefined
      }
    )
    firstSentId ??= sent.messageId || undefined
    options.onMessageSent?.()
  }
  await deliverLarkMessage(
    client,
    target,
    'file',
    { file_key: uploaded.fileKey },
    {
      replyInThreadDisabled: options.replyInThreadDisabled,
      uuid: options.uuid ? `${options.uuid}:file` : undefined
    }
  )
  return firstSentId
}

/** Resolves and delivers a group reply as native-mention `text`; returns true when delivered. */
export async function tryDeliverLarkGroupMentions(params: {
  client: LarkRestClient
  target: LarkDeliveryTarget
  markdown: string
  replyInThreadDisabled: Set<string>
  resolveGroupMentions?: LarkGroupMentionResolver
  uuid?: string
  stateStore?: LarkStateStore
  externalId?: string
  fallbackOnPreSendError?: boolean
}): Promise<boolean> {
  const { client, target, markdown, resolveGroupMentions, stateStore, externalId, uuid } = params
  if (!target.isGroup || !markdown.includes('@') || !resolveGroupMentions) {
    return false
  }
  if (
    stateStore &&
    externalId &&
    uuid &&
    stateStore
      .listPendingStatusCards(target.appId, externalId)
      .some((card) => card.patchedAnswerDeliveryId === uuid && !card.patchFolded)
  ) {
    return false
  }
  const mentions = await resolveGroupMentions(client, target, markdown)
  if (!mentions.hasMentions) {
    return false
  }
  let sentAny = false
  try {
    const sentId = await deliverLarkMentionText(client, target, markdown, mentions.text, {
      replyInThreadDisabled: params.replyInThreadDisabled,
      uuid,
      resolvedTags: mentions.resolvedTags,
      onMessageSent: () => {
        sentAny = true
      }
    })
    recordLarkSentReply(sentId, markdown)
    return true
  } catch (error) {
    if (params.fallbackOnPreSendError && !sentAny && !isLarkQuotaExceededError(error)) {
      console.warn('[lark-bridge] native mention delivery failed; falling back to card', error)
      return false
    }
    throw error
  }
}
