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
import { awaitWithinTimeout } from './lark-http-response'
import {
  applyThreadHandledRecord,
  createParentLookupBudget,
  registerChatOpening,
  setThreadPendingPreviewRecord,
  type LarkThreadPendingPreview
} from './lark-main-chat-recovery-state'
import { isLarkAddressedToOther, larkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore, LarkThreadRecord } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export { applyThreadHandledRecord, setThreadPendingPreviewRecord, type LarkThreadPendingPreview }

const PARENT_LOOKUP_TIMEOUT_MS = 3_000
const MAX_NON_OWN_PARENTS = 500

const chatRecoveryGates = new WeakMap<Map<string, Promise<void>>, Map<string, Promise<void>>>()
const chatOpenings = new WeakMap<Map<string, Promise<void>>, Map<string, Set<Promise<void>>>>()

const isMainChatRecord = (t: Pick<LarkThreadRecord, 'replyMode' | 'threadId'>): boolean =>
  effectiveLarkGroupReplyMode(t.replyMode, t.threadId) === 'main_chat'

function mapFor<V>(
  weak: WeakMap<Map<string, Promise<void>>, Map<string, V>>,
  queues: Map<string, Promise<void>>
): Map<string, V> {
  let inner = weak.get(queues)
  if (!inner) {
    inner = new Map()
    weak.set(queues, inner)
  }
  return inner
}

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

async function waitForGroupParent(
  deps: {
    stateStore: LarkStateStore
    resolveMainChatParent?: (
      app: LarkAppCredential,
      event: LarkInboundMessageEvent
    ) => Promise<void>
  },
  app: LarkAppCredential,
  event: LarkInboundMessageEvent,
  eligible: boolean,
  pending: (id?: string) => string | undefined,
  hasMainChatInGroup: () => boolean,
  waitForOpenings?: readonly Promise<void>[]
): Promise<void> {
  if (waitForOpenings && !findGroupThreadForEvent(deps.stateStore, event.appId, event)) {
    await awaitWithinTimeout(Promise.allSettled(waitForOpenings), PARENT_LOOKUP_TIMEOUT_MS).catch(
      () => undefined
    )
  }
  if (
    eligible &&
    event.parentId &&
    deps.resolveMainChatParent &&
    !findGroupThreadForEvent(deps.stateStore, event.appId, event) &&
    !pending(event.parentId) &&
    !pending(event.rootId) &&
    hasMainChatInGroup()
  ) {
    await deps.resolveMainChatParent(app, event)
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
  const chatKey = `${appId}:${event.chatId}`
  const existingNow = !threadId
    ? findGroupThreadForEvent(deps.stateStore, appId, event)?.threadId
    : undefined
  const unboundNow = !threadId && !existingNow && !pending(event.parentId) && !pending(event.rootId)
  const eligible = canRecoverMainChatParent(deps.getBot?.(app.botId), app, event, mentionedBot)
  const openingsMap = !threadId ? mapFor(chatOpenings, topicQueues) : undefined
  const activeOpenings = openingsMap?.get(chatKey)
  // Snapshot older openings before registering this opening so waits stay strictly acyclic.
  const waitForOpenings =
    unboundNow && event.parentId && eligible && activeOpenings && activeOpenings.size > 0
      ? [...activeOpenings]
      : undefined
  const hasMainChatInGroup = (): boolean =>
    deps.stateStore
      .listThreadsForApp(appId)
      .some((t) => t.chatId === event.chatId && isMainChatRecord(t))
  const needsRecoveryNow = Boolean(
    unboundNow &&
    event.parentId &&
    deps.resolveMainChatParent &&
    eligible &&
    !deps.stateStore.findThread(appId, { replyMessageId: event.parentId }) &&
    hasMainChatInGroup()
  )
  const finishOpening =
    openingsMap && unboundNow && mentionedBot && eligible
      ? registerChatOpening(openingsMap, chatKey)
      : undefined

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

  const gates = !threadId ? mapFor(chatRecoveryGates, topicQueues) : undefined
  const prevGate = gates?.get(chatKey)
  if (!gates || (!needsRecoveryNow && !waitForOpenings && !prevGate)) {
    try {
      return await enqueue()
    } finally {
      finishOpening?.()
    }
  }

  const { promise: myGate, resolve: resolveGate } = Promise.withResolvers<void>()
  gates.set(chatKey, myGate)
  let work: Promise<void>
  try {
    try {
      await prevGate
      await waitForGroupParent(
        deps,
        app,
        event,
        eligible,
        pending,
        hasMainChatInGroup,
        waitForOpenings
      )
      work = enqueue()
    } finally {
      if (gates.get(chatKey) === myGate) {
        gates.delete(chatKey)
      }
      resolveGate()
    }
    return await work
  } finally {
    finishOpening?.()
  }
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
  const consumeLookupBudget = createParentLookupBudget(now)
  const rememberNonOwn = (key: string): void => {
    nonOwnParents.delete(key)
    nonOwnParents.add(key)
    if (nonOwnParents.size > MAX_NON_OWN_PARENTS) {
      nonOwnParents.delete(nonOwnParents.values().next().value!)
    }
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
      if (!client || client.quotaPause?.() || !consumeLookupBudget(app.appId, event.chatId)) {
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
