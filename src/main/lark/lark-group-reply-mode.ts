// Centralized group reply-mode resolution for new top-level Feishu/Lark group @mentions.
import { botLarkGroupReplyMode, type Bot } from '../../shared/bot-types'
import {
  DEFAULT_LARK_GROUP_REPLY_MODE,
  type LarkGroupReplyMode
} from '../../shared/connector-bot-lark-contract'
import type { LarkStateStore, LarkThreadRecord } from './lark-state-store'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export type LarkGroupReplyModeContext = {
  bot: Pick<Bot, 'larkGroupReplyMode'>
  appId: string
  chatId: string
}

export type LarkGroupReplyModeResolver = (context: LarkGroupReplyModeContext) => LarkGroupReplyMode

/**
 * Resolves the group reply mode for a new main-chat @mention.
 * Future per-group overrides plug in here by (bot, appId, chatId) with fallback to the bot default.
 */
export function resolveLarkGroupReplyMode(context: LarkGroupReplyModeContext): LarkGroupReplyMode {
  return botLarkGroupReplyMode(context.bot)
}

export function normalizeLarkGroupReplyMode(
  mode: LarkGroupReplyMode | undefined
): LarkGroupReplyMode {
  return mode ?? DEFAULT_LARK_GROUP_REPLY_MODE
}

/** Keeps omt_* platform threads in thread mode so replyToMessageId is never a thread ID. */
export function effectiveLarkGroupReplyMode(
  mode: LarkGroupReplyMode | undefined,
  containerId: string
): LarkGroupReplyMode {
  return normalizeLarkGroupReplyMode(mode) === 'main_chat' && !containerId.startsWith('omt_')
    ? 'main_chat'
    : 'thread'
}

export function mainChatReplyRecorder(
  stateStore: LarkStateStore,
  appId: string,
  containerId: string | undefined,
  replyMode: LarkGroupReplyMode | undefined
): ((messageId: string) => void) | undefined {
  if (replyMode !== 'main_chat' || !containerId) {
    return undefined
  }
  return (messageId: string) => stateStore.recordThreadReplyMessage(appId, containerId, messageId)
}

/** Resolves group thread delivery routing fields (reply target, mode, and main-chat reply recorder). */
export function resolveGroupThreadDelivery(
  stateStore: LarkStateStore,
  appId: string,
  thread: LarkThreadRecord
): {
  replyToMessageId: string
  replyMode: LarkGroupReplyMode
  recordSentMessage?: (messageId: string) => void
} {
  const replyMode = effectiveLarkGroupReplyMode(thread.replyMode, thread.threadId)
  return {
    replyToMessageId: replyMode === 'main_chat' ? thread.threadId : thread.rootMessageId,
    replyMode,
    recordSentMessage: mainChatReplyRecorder(stateStore, appId, thread.threadId, replyMode)
  }
}

/** Persists a newly opened group thread record and returns its resolved reply mode and target id. */
export function persistOpenedGroupThread(params: {
  stateStore: LarkStateStore
  appId: string
  botId: string
  chatId: string
  messageId: string
  eventThreadId?: string
  eventRootId?: string
  requestedMode: LarkGroupReplyMode
  openedThreadId: string
  openedStatusId?: string
  now: number
}): { replyMode: LarkGroupReplyMode; replyToMessageId: string } {
  const {
    stateStore,
    appId,
    botId,
    chatId,
    messageId,
    eventThreadId,
    eventRootId,
    requestedMode,
    openedThreadId,
    openedStatusId,
    now
  } = params
  const replyMode = effectiveLarkGroupReplyMode(requestedMode, openedThreadId)
  const rootMessageId =
    replyMode === 'main_chat' || (!eventThreadId && openedThreadId !== messageId)
      ? messageId
      : (eventRootId ?? messageId)
  stateStore.upsertThread({
    appId,
    threadId: openedThreadId,
    rootMessageId,
    latestMessageId: messageId,
    chatId,
    botId,
    replyMode,
    now
  })
  if (replyMode === 'main_chat') {
    stateStore.recordThreadReplyMessage(appId, openedThreadId, openedStatusId, now)
  }
  return {
    replyMode,
    replyToMessageId: replyMode === 'main_chat' ? openedThreadId : messageId
  }
}

/** Opens or reuses a Lark group or DM-topic container while persisting reply-mode routing state. */
export async function openOrReuseLarkContainerCore<TClient>(
  params: {
    client: TClient
    routed: LarkRoutedMessage
    stateStore: LarkStateStore
    replyInThreadDisabled: Set<string>
    resolveGroupReplyMode?: LarkGroupReplyModeResolver
    now: number
  },
  openGroupThread: (
    client: TClient,
    routed: LarkRoutedMessage,
    replyInThreadDisabled: Set<string>,
    replyMode: LarkGroupReplyMode,
    onOpened: (threadId: string, statusMessageId?: string) => void
  ) => Promise<{ threadId: string; statusMessageId?: string }>
) {
  const { client, routed, stateStore, replyInThreadDisabled, now } = params
  const resolveGroupReplyMode = params.resolveGroupReplyMode ?? resolveLarkGroupReplyMode
  const existingThreadId = routed.existingThreadId ?? routed.event.threadId
  const existingThread =
    routed.isGroup && existingThreadId
      ? stateStore.findThread(routed.app.appId, { threadId: existingThreadId })
      : null
  const { messageId, threadId, rootId, chatId } = routed.event
  let containerId = chatId
  let statusMessageId: string | undefined
  let replyToMessageId: string | undefined
  let replyMode: LarkGroupReplyMode | undefined
  if (routed.isGroup && routed.existingThreadId) {
    containerId = routed.existingThreadId
    const threadTarget = existingThread?.threadId ?? routed.existingThreadId
    replyMode = effectiveLarkGroupReplyMode(existingThread?.replyMode, threadTarget)
    const rootMessageId = routed.existingRootMessageId ?? messageId
    replyToMessageId = replyMode === 'main_chat' ? threadTarget : rootMessageId
    stateStore.upsertThread({
      appId: routed.app.appId,
      threadId: containerId,
      rootMessageId,
      latestMessageId: messageId,
      chatId,
      botId: routed.bot.id,
      replyMode,
      now
    })
  } else if (routed.isGroup) {
    const requestedMode = threadId
      ? 'thread'
      : resolveGroupReplyMode({ bot: routed.bot, appId: routed.app.appId, chatId })
    ;({ threadId: containerId, statusMessageId } = await openGroupThread(
      client,
      routed,
      replyInThreadDisabled,
      requestedMode,
      (openedThreadId, openedStatusId) => {
        ;({ replyMode, replyToMessageId } = persistOpenedGroupThread({
          stateStore,
          appId: routed.app.appId,
          botId: routed.bot.id,
          chatId,
          messageId,
          eventThreadId: threadId,
          eventRootId: rootId,
          requestedMode,
          openedThreadId,
          openedStatusId,
          now
        }))
      }
    ))
  } else if (threadId) {
    containerId = threadId
    const rootMessageId = (replyToMessageId = rootId ?? messageId)
    stateStore.upsertThread({
      appId: routed.app.appId,
      threadId: containerId,
      rootMessageId,
      latestMessageId: messageId,
      chatId,
      botId: routed.bot.id,
      direct: true,
      now
    })
  }
  return { containerId, statusMessageId, replyToMessageId, replyMode, existingThread }
}

/**
 * Resolves the tracked group conversation for an inbound event using threadId, unthreaded parentId,
 * then non-omt rootId fallback so queue serialization and route binding use identical rules.
 */
export function findGroupThreadForEvent(
  stateStore: LarkStateStore,
  appId: string,
  event: Pick<LarkInboundMessageEvent, 'threadId' | 'parentId' | 'rootId'>
): LarkThreadRecord | null {
  let thread = event.threadId ? stateStore.findThread(appId, { threadId: event.threadId }) : null
  if (!thread && !event.threadId && event.parentId) {
    const byParent = stateStore.findThread(appId, { replyMessageId: event.parentId })
    if (byParent && !byParent.threadId.startsWith('omt_')) {
      thread = byParent
    }
  }
  // Only plain-reply fallbacks (non-omt_ IDs) match by root_id; real omt_* threads require thread_id.
  // A main_chat record only matches main-chat follow-ups so replies inside an existing thread stay in-thread.
  if (!thread && event.rootId) {
    const matchesByRoot = (entry: LarkThreadRecord): boolean =>
      !entry.threadId.startsWith('omt_') && !(event.threadId && entry.replyMode === 'main_chat')
    const byRoot = stateStore.findThread(appId, { rootMessageId: event.rootId })
    if (byRoot) {
      thread = matchesByRoot(byRoot)
        ? byRoot
        : (stateStore
            .listThreadsForApp(appId)
            .find((t) => t.rootMessageId === event.rootId && matchesByRoot(t)) ?? null)
    }
  }
  return thread
}

/** Refines a base group thread lookup with main-chat replyMessageId matching and topic isolation. */
export function resolveLarkGroupThread(
  deps: { stateStore: LarkStateStore },
  appId: string,
  event: Pick<LarkInboundMessageEvent, 'threadId' | 'parentId' | 'rootId'>,
  fallbackThread: LarkThreadRecord | null
): LarkThreadRecord | null {
  if (event.threadId && fallbackThread?.threadId === event.threadId) {
    return fallbackThread
  }
  if (!event.threadId && event.parentId) {
    const byParent = deps.stateStore.findThread(appId, { replyMessageId: event.parentId })
    if (byParent && !byParent.threadId.startsWith('omt_')) {
      return byParent
    }
  }
  if (
    fallbackThread &&
    !fallbackThread.threadId.startsWith('omt_') &&
    !(event.threadId && fallbackThread.replyMode === 'main_chat')
  ) {
    return fallbackThread
  }
  return findGroupThreadForEvent(deps.stateStore, appId, event)
}

/** Runs a group inbound handler in per-thread or opening-mention order without early release while opening. */
export function runLarkGroupInOrder(
  deps: { stateStore: LarkStateStore },
  topicQueues: Map<string, Promise<void>>,
  app: { botOpenId?: string },
  event: Pick<
    LarkInboundMessageEvent,
    'appId' | 'chatType' | 'threadId' | 'parentId' | 'rootId' | 'messageId' | 'mentions'
  >,
  serialize: (
    queues: Map<string, Promise<void>>,
    key: string,
    work: (release?: () => void) => Promise<void>
  ) => Promise<void>,
  run: (onQueued?: () => void) => Promise<void>
): Promise<void> {
  const { appId, threadId } = event
  const existing = !threadId
    ? findGroupThreadForEvent(deps.stateStore, appId, event)?.threadId
    : undefined
  const pending = (id?: string) => (id && topicQueues.has(`${appId}:${id}`) ? id : undefined)
  const mentionedBot = Boolean(
    app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
  )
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
