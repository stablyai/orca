// Centralized group reply-mode resolution for new top-level Feishu/Lark group @mentions.
import { botLarkGroupReplyMode, type Bot } from '../../shared/bot-types'
import {
  DEFAULT_LARK_GROUP_REPLY_MODE,
  type LarkGroupReplyMode
} from '../../shared/connector-bot-lark-contract'
import type { LarkStateStore, LarkThreadRecord } from './lark-state-store'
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
