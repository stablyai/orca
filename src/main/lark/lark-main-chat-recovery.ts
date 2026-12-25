// Cross-restart main-chat preview checkpoints, pre-flush parentId recovery, and router thread context.
import type { Bot } from '../../shared/bot-types'
import { localGroupAllowed, localSenderRole } from '../local-connectors/sender-role'
import { isOwnLarkMessage } from './lark-action-context'
import type { LarkAppCredential } from './lark-credential-store'
import {
  effectiveLarkGroupReplyMode,
  findGroupThreadForEvent,
  resolveLarkGroupThread
} from './lark-group-reply-mode'
import { isLarkAddressedToOther, larkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore, LarkThreadRecord } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export type LarkThreadPendingPreview = {
  readonly cardMessageId?: string
  readonly fileKey: string
}

const PARENT_LOOKUP_TIMEOUT_MS = 3_000
const MAX_NON_OWN_PARENTS = 500
const PARENT_LOOKUP_WINDOW_MS = 60_000
const MAX_PARENT_LOOKUPS_PER_WINDOW = 10

const chatRecoveryGates = new WeakMap<Map<string, Promise<void>>, Map<string, Promise<void>>>()
const isMainChatRecord = (t: Pick<LarkThreadRecord, 'replyMode' | 'threadId'>): boolean =>
  effectiveLarkGroupReplyMode(t.replyMode, t.threadId) === 'main_chat'

function canRecoverMainChatParent(
  bot: Pick<Bot, 'paused' | 'members'> | null | undefined,
  app: Pick<LarkAppCredential, 'appId' | 'botOpenId' | 'ownerOpenId'>,
  event: LarkInboundMessageEvent,
  mentionedBot: boolean
): boolean {
  if (
    !bot ||
    bot.paused ||
    (!mentionedBot && isLarkAddressedToOther(event.mentions, app.botOpenId))
  ) {
    return false
  }
  const owner = event.senderType === 'user' ? app.ownerOpenId : null
  if (localSenderRole(bot, 'lark', app.appId, owner, event.senderOpenId) !== null) {
    return event.senderType === 'user' || mentionedBot
  }
  return (
    event.senderType === 'user' &&
    mentionedBot &&
    localGroupAllowed(bot, 'lark', app.appId, event.chatId)
  )
}

export function applyThreadHandledRecord(
  existing: LarkThreadRecord,
  createTime: string | null | undefined,
  now: number,
  reset: boolean
): LarkThreadRecord | null {
  if (createTime === null) {
    if (!existing.lastHandledCreateTime) {
      return null
    }
    const { lastHandledCreateTime: _cleared, ...rest } = existing
    return { ...rest, updatedAt: now }
  }
  const nextMs = createTime?.trim() ? Number(createTime) : Number.NaN
  if (!Number.isFinite(nextMs)) {
    return null
  }
  const prev = existing.lastHandledCreateTime
  return {
    ...existing,
    updatedAt: now,
    lastHandledCreateTime: !reset && prev && Number(prev) > nextMs ? prev : createTime
  }
}

/** Runs a group inbound handler in per-thread or opening-mention order without early release while opening. */
export async function runLarkGroupInOrder(
  deps: {
    stateStore: LarkStateStore
    getBot?: (botId: string) => Pick<Bot, 'paused' | 'members'> | null
    resolveMainChatParent?: (
      app: LarkAppCredential,
      event: LarkInboundMessageEvent
    ) => Promise<void>
  },
  topicQueues: Map<string, Promise<void>>,
  app: LarkAppCredential,
  event: LarkInboundMessageEvent,
  serialize: (
    queues: Map<string, Promise<void>>,
    key: string,
    work: (release?: () => void) => Promise<void>
  ) => Promise<void>,
  run: (onQueued?: () => void) => Promise<void>
): Promise<void> {
  const { appId, threadId } = event
  const pending = (id?: string) => (id && topicQueues.has(`${appId}:${id}`) ? id : undefined)
  const mentionedBot = Boolean(
    app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
  )
  const needsRecovery = Boolean(
    !threadId &&
    event.parentId &&
    deps.resolveMainChatParent &&
    canRecoverMainChatParent(deps.getBot?.(app.botId), app, event, mentionedBot) &&
    !deps.stateStore.findThread(appId, { replyMessageId: event.parentId }) &&
    !pending(event.parentId) &&
    !pending(event.rootId) &&
    deps.stateStore
      .listThreadsForApp(appId)
      .some((t) => t.chatId === event.chatId && isMainChatRecord(t))
  )
  const gates = !threadId
    ? (chatRecoveryGates.get(topicQueues) ??
      chatRecoveryGates.set(topicQueues, new Map()).get(topicQueues)!)
    : undefined
  const chatKey = `${appId}:${event.chatId}`
  const prevGate = gates?.get(chatKey)
  const enqueue = (): Promise<void> => {
    const existing = !threadId
      ? findGroupThreadForEvent(deps.stateStore, appId, event)?.threadId
      : undefined
    const key =
      threadId ||
      existing ||
      pending(event.parentId) ||
      pending(event.rootId) ||
      (mentionedBot ? event.messageId : undefined)
    const releaseEarly = !threadId && Boolean(existing)
    return key
      ? serialize(topicQueues, `${appId}:${key}`, (release?: () => void) =>
          run(releaseEarly ? release : undefined)
        )
      : run()
  }
  if (!gates || (!needsRecovery && !prevGate)) {
    return enqueue()
  }
  const { promise: myGate, resolve } = Promise.withResolvers<void>()
  gates.set(chatKey, myGate)
  let work: Promise<void>
  try {
    await prevGate
    if (
      needsRecovery &&
      event.parentId &&
      !deps.stateStore.findThread(appId, { replyMessageId: event.parentId })
    ) {
      await deps.resolveMainChatParent!(app, event)
    }
    work = enqueue()
  } finally {
    if (gates.get(chatKey) === myGate) {
      gates.delete(chatKey)
    }
    resolve()
  }
  return work
}

export function setThreadPendingPreviewRecord(
  existing: LarkThreadRecord,
  deliveryId: string,
  preview: LarkThreadPendingPreview | null,
  now: number
): LarkThreadRecord | null {
  const prev = existing.pendingPreviews
  if (!preview) {
    if (!prev || !(deliveryId in prev)) {
      return null
    }
    const { [deliveryId]: _removed, ...rest } = prev
    const { pendingPreviews: _old, ...base } = existing
    return Object.keys(rest).length > 0
      ? { ...base, pendingPreviews: rest, updatedAt: now }
      : { ...base, updatedAt: now }
  }
  const cur = prev?.[deliveryId]
  if (cur && cur.fileKey === preview.fileKey && cur.cardMessageId === preview.cardMessageId) {
    return null
  }
  const nextEntry: LarkThreadPendingPreview = {
    ...(preview.cardMessageId ? { cardMessageId: preview.cardMessageId } : {}),
    fileKey: preview.fileKey
  }
  return { ...existing, pendingPreviews: { ...prev, [deliveryId]: nextEntry }, updatedAt: now }
}

export function buildLarkThreadContext(
  deps: { stateStore: LarkStateStore },
  appId: string,
  event: Pick<LarkInboundMessageEvent, 'chatId' | 'threadId' | 'parentId' | 'rootId'>,
  isGroup: boolean,
  fallbackThread: LarkThreadRecord | null
): {
  active: LarkThreadRecord | null
  place: { kind: 'group' | 'dm'; chatId: string; threadId?: string; externalId?: string }
} {
  const active = isGroup ? resolveLarkGroupThread(deps, appId, event, fallbackThread) : null
  const muteThreadId = isGroup ? (active?.threadId ?? event.threadId ?? event.rootId) : undefined
  return {
    active,
    place: {
      kind: isGroup ? 'group' : 'dm',
      chatId: event.chatId,
      threadId: active?.threadId,
      externalId: muteThreadId ? larkConversationExternalId(appId, muteThreadId) : undefined
    }
  }
}

/**
 * Self-heals an unpersisted main-chat bot reply binding (e.g. host crashed after Feishu published a
 * preview card but before disk flush completed) by inspecting GET /open-apis/im/v1/messages/:parentId.
 * Fails closed when the parent is not owned by this app, lives in another chat/topic, or is unreadable.
 */
export function createMainChatParentResolver(
  clients: ReadonlyMap<
    string,
    Pick<LarkRestClient, 'getMessage'> & Partial<Pick<LarkRestClient, 'quotaPause'>>
  >,
  stateStore: LarkStateStore,
  now: () => number = Date.now
): (app: LarkAppCredential, event: LarkInboundMessageEvent) => Promise<void> {
  const inFlight = new Map<string, Promise<void>>()
  const nonOwnParents = new Set<string>()
  const lookupTimestamps = new Map<string, number[]>()
  const rememberNonOwn = (key: string): void => {
    nonOwnParents.delete(key)
    nonOwnParents.add(key)
    if (nonOwnParents.size > MAX_NON_OWN_PARENTS) {
      nonOwnParents.delete(nonOwnParents.values().next().value!)
    }
  }
  const consumeLookupBudget = (appId: string): boolean => {
    const ts = now()
    const recent = (lookupTimestamps.get(appId) ?? []).filter(
      (t) => t > ts - PARENT_LOOKUP_WINDOW_MS
    )
    if (recent.length >= MAX_PARENT_LOOKUPS_PER_WINDOW) {
      lookupTimestamps.set(appId, recent)
      return false
    }
    recent.push(ts)
    lookupTimestamps.set(appId, recent)
    return true
  }

  return (app, event) => {
    const parentId = event.parentId
    const cacheKey = parentId ? `${app.appId}\0${parentId}` : ''
    if (
      !parentId ||
      event.threadId ||
      event.chatType !== 'group' ||
      nonOwnParents.has(cacheKey) ||
      stateStore.findThread(app.appId, { replyMessageId: parentId })
    ) {
      return Promise.resolve()
    }
    const existing = inFlight.get(cacheKey)
    if (existing) {
      return existing
    }
    const run = (async () => {
      const client = clients.get(app.appId)
      if (!client || client.quotaPause?.() || !consumeLookupBudget(app.appId)) {
        return
      }
      const items = await client
        .getMessage(parentId, { maxRateLimitRetries: 0, timeoutMs: PARENT_LOOKUP_TIMEOUT_MS })
        .catch(() => null)
      const parent = items?.find((m) => m.messageId === parentId) ?? items?.[0]
      if (!parent || parent.deleted || parent.threadId || parent.chatId !== event.chatId) {
        return
      }
      if (!isOwnLarkMessage(parent, app.appId, app.botOpenId)) {
        rememberNonOwn(cacheKey)
        return
      }
      if (!parent.parentId) {
        return
      }
      const matched =
        stateStore.findThread(app.appId, { threadId: parent.parentId }) ??
        stateStore.findThread(app.appId, { replyMessageId: parent.parentId }) ??
        stateStore
          .listThreadsForApp(app.appId)
          .find(
            (t) =>
              t.chatId === event.chatId &&
              t.latestMessageId === parent.parentId &&
              isMainChatRecord(t)
          ) ??
        null
      if (matched && matched.chatId === event.chatId && isMainChatRecord(matched)) {
        stateStore.recordThreadReplyMessage(app.appId, matched.threadId, parentId)
      }
    })().finally(() => inFlight.delete(cacheKey))
    inFlight.set(cacheKey, run)
    return run
  }
}
