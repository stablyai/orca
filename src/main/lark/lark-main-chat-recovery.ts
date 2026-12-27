// Cross-restart main-chat preview checkpoints, pre-flush parentId recovery, and router thread context.
import type { Bot } from '../../shared/bot-types'
import { isOwnLarkMessage } from './lark-action-context'
import type { LarkAppCredential } from './lark-credential-store'
import { findGroupThreadForEvent } from './lark-group-reply-mode'
import { awaitWithinTimeout } from './lark-http-response'
import {
  applyThreadHandledRecord,
  buildLarkThreadContext,
  canRecoverMainChatParent,
  createParentLookupBudget,
  hasExactParentBinding,
  isMainChatRecord,
  openGroupThread,
  planGroupRecovery,
  registerChatOpening,
  setThreadPendingPreviewRecord
} from './lark-main-chat-recovery-state'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export { applyThreadHandledRecord, buildLarkThreadContext, setThreadPendingPreviewRecord }

const PARENT_LOOKUP_TIMEOUT_MS = 3_000
const MAX_NON_OWN_PARENTS = 500

const chatRecoveryGates = new WeakMap<Map<string, Promise<void>>, Map<string, Promise<void>>>()
const chatOpenings = new WeakMap<Map<string, Promise<void>>, Map<string, Set<Promise<void>>>>()
const pendingAskings = new WeakMap<LarkInboundMessageEvent, Promise<LarkInboundMessageEvent>>()
const orderedGroupEvents = new WeakSet<LarkInboundMessageEvent>()

export function rememberLarkAsker(
  event: LarkInboundMessageEvent,
  asking?: Promise<LarkInboundMessageEvent>
): Promise<LarkInboundMessageEvent> | undefined {
  if (asking) {
    pendingAskings.set(event, asking)
  }
  return asking
}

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

type GroupOrderDeps = {
  stateStore: LarkStateStore
  hasChat?: (externalId: string) => boolean
  getApp?: (appId: string) => Pick<LarkAppCredential, 'botId'> | null
  getBot?: (botId: string) => Pick<Bot, 'paused' | 'members'> | null
  resolveMainChatParent?: (app: LarkAppCredential, event: LarkInboundMessageEvent) => Promise<void>
}

type GroupSerialize = (
  queues: Map<string, Promise<void>>,
  key: string,
  work: (release?: () => void) => Promise<void>
) => Promise<void>

async function waitForGroupParent(
  deps: GroupOrderDeps,
  app: LarkAppCredential,
  event: LarkInboundMessageEvent,
  options: {
    eligible: boolean
    mentionedBot: boolean
    asking?: Promise<LarkInboundMessageEvent>
    pending: (id?: string) => string | undefined
    hasMainChatInGroup: () => boolean
    waitForOpenings?: readonly Promise<void>[]
  }
): Promise<void> {
  const { mentionedBot, asking, pending, hasMainChatInGroup, waitForOpenings } = options
  let eligible = options.eligible
  if (event.senderType !== 'user' && asking) {
    const resolved = await asking.catch(() => event)
    eligible = canRecoverMainChatParent(
      deps.getBot?.(app.botId),
      app,
      resolved,
      mentionedBot,
      deps.getApp
    )
  }
  if (!eligible) {
    return
  }
  if (waitForOpenings && !hasExactParentBinding(deps.stateStore, event.appId, event.parentId)) {
    await awaitWithinTimeout(Promise.allSettled(waitForOpenings), PARENT_LOOKUP_TIMEOUT_MS).catch(
      () => undefined
    )
  }
  if (
    event.parentId &&
    deps.resolveMainChatParent &&
    !hasExactParentBinding(deps.stateStore, event.appId, event.parentId) &&
    !pending(event.parentId) &&
    hasMainChatInGroup()
  ) {
    await deps.resolveMainChatParent(app, event)
  }
}

/** Registers opening tracking only after delegated identity resolves and passes live authorization. */
async function runWithDelegatedOpening(
  deps: Pick<GroupOrderDeps, 'getApp' | 'getBot'>,
  app: LarkAppCredential,
  event: LarkInboundMessageEvent,
  asking: Promise<LarkInboundMessageEvent>,
  openingsMap: Map<string, Set<Promise<void>>>,
  chatKey: string,
  run: () => Promise<void>
): Promise<void> {
  let finishOpening: (() => void) | undefined
  try {
    const resolved = await asking.catch(() => event)
    if (canRecoverMainChatParent(deps.getBot?.(app.botId), app, resolved, true, deps.getApp)) {
      finishOpening = registerChatOpening(openingsMap, chatKey)
    }
    return await run()
  } finally {
    finishOpening?.()
  }
}

export async function orderLarkParent(
  deps: GroupOrderDeps,
  topicQueues: Map<string, Promise<void>>,
  app: LarkAppCredential,
  event: LarkInboundMessageEvent,
  serialize: GroupSerialize,
  run: (onQueued?: () => void) => Promise<void>,
  asking?: Promise<LarkInboundMessageEvent>
): Promise<boolean> {
  if (!event.parentId || orderedGroupEvents.has(event)) {
    return false
  }
  await runLarkGroupInOrder(deps, topicQueues, app, event, serialize, run, asking)
  return true
}

/** Runs a group inbound handler in per-thread or opening-mention order without early release while opening. */
export async function runLarkGroupInOrder(
  deps: GroupOrderDeps,
  topicQueues: Map<string, Promise<void>>,
  app: LarkAppCredential,
  event: LarkInboundMessageEvent,
  serialize: GroupSerialize,
  run: (onQueued?: () => void) => Promise<void>,
  asking: Promise<LarkInboundMessageEvent> | undefined = pendingAskings.get(event)
): Promise<void> {
  orderedGroupEvents.add(event)
  const { appId, threadId } = event
  const pending = (id?: string) => (id && topicQueues.has(`${appId}:${id}`) ? id : undefined)
  const mentionedBot = Boolean(
    app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
  )
  const chatKey = `${appId}:${event.chatId}`
  const existingNow = !threadId
    ? openGroupThread(deps, findGroupThreadForEvent(deps.stateStore, appId, event))?.threadId
    : undefined
  const openingsMap = !threadId ? mapFor(chatOpenings, topicQueues) : undefined
  // Snapshot older openings before registering this opening so waits stay strictly acyclic.
  const plan = planGroupRecovery({
    stateStore: deps.stateStore,
    bot: deps.getBot?.(app.botId),
    app,
    event,
    mentionedBot,
    pending,
    existingNow,
    hasResolver: Boolean(deps.resolveMainChatParent),
    activeOpenings: openingsMap?.get(chatKey),
    hasAsking: Boolean(asking),
    getApp: deps.getApp
  })
  const finishOpening =
    openingsMap && plan.trackOpening ? registerChatOpening(openingsMap, chatKey) : undefined

  const enqueue = (): Promise<void> => {
    const existing = !threadId
      ? openGroupThread(deps, findGroupThreadForEvent(deps.stateStore, appId, event))?.threadId
      : undefined
    const key =
      threadId ||
      existing ||
      pending(event.parentId) ||
      pending(event.rootId) ||
      (mentionedBot ? event.messageId : undefined)
    const releaseEarly = !threadId && Boolean(existing)
    const invoke = (release?: () => void) => {
      const call = () => run(releaseEarly ? release : undefined)
      return !existing && plan.trackDelegatedOpening && openingsMap && asking
        ? runWithDelegatedOpening(deps, app, event, asking, openingsMap, chatKey, call)
        : call()
    }
    return key ? serialize(topicQueues, `${appId}:${key}`, invoke) : run()
  }

  const gates = !threadId ? mapFor(chatRecoveryGates, topicQueues) : undefined
  const prevGate = gates?.get(chatKey)
  if (!gates || (!plan.needsRecoveryNow && !plan.waitForOpenings && !prevGate)) {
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
      await waitForGroupParent(deps, app, event, {
        eligible: plan.eligible,
        mentionedBot,
        asking: plan.resolveBotAsker ? asking : undefined,
        pending,
        hasMainChatInGroup: plan.hasMainChatInGroup,
        waitForOpenings: plan.waitForOpenings
      })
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
      hasExactParentBinding(stateStore, app.appId, parentId)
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
