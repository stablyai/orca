// A bot's chats as a read shows them: its base's chats with live status, tabs, read state and seen
// marks laid over them, read fresh on every read.
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { agentAttentionTurnAt } from '#shared/agent-status/presentation/agent-turn-unread'
import type { handedAgentRows } from '#shared/bots/work/bot-activity-handed-agents'
import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotChatHostFacts } from '#shared/bots/chat-tree/bot-chat-tree-model'
import type { BotChatBaseChat, BotChatInputs } from './bot-chat-tree-base'
import { chatLive, terminalRunChats, type BotChatUnread } from './bot-chat-tree-rows'

/** Retry wake delay when reading `bot-items` fails, keeping the chat tree available while recovering. */
export const ITEMS_READ_RETRY_WAKE_MS = 5_000

export type BotChatNeedsYouItems = {
  chatIds: readonly string[]
  snoozedByChat?: readonly { chatId: string; wakeAt: number }[]
  nextWakeAt?: number
  nextWakeInMs?: number
  /** True when the wake hint came from an error fallback rather than a live snooze deadline. */
  retryFallback?: true
}

const lastNeedsYouWakeBySource = new WeakMap<object, Map<string, number>>()

type NeedsYouItemsOutcome =
  | { ok: true; value: BotChatNeedsYouItems }
  | { ok: false; error: unknown }

/** Starts reading `needsYouItems` without rejecting so `Promise.all` stays non-fatal while `host.keep` runs. */
export function startChatTreeNeedsYouRead(
  read: ((botId: string) => Promise<BotChatNeedsYouItems>) | undefined,
  botId: string
): Promise<NeedsYouItemsOutcome> | null {
  return read
    ? read(botId).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
      )
    : null
}

/** Reads `needsYouItems` while preserving chat-tree availability, viewer scope isolation, and a wake hint on failure. */
export async function readChatTreeNeedsYouItems(
  source: object,
  cacheKey: string | null,
  read: Promise<NeedsYouItemsOutcome> | null,
  now: number,
  options?: { allowedChatIds?: ReadonlySet<string>; rootOf?: (id: string) => string }
): Promise<BotChatNeedsYouItems> {
  if (!read) {
    return { chatIds: [] }
  }
  const byBot = lastNeedsYouWakeBySource.get(source)
  const outcome = await read
  if (outcome.ok) {
    const result = outcome.value
    const normalize = options?.rootOf ?? ((id: string) => id)
    const allowed = options?.allowedChatIds
    const chatIds = [
      ...new Set(result.chatIds.map(normalize).filter((id) => !allowed || allowed.has(id)))
    ]
    let nextWakeAt: number | undefined
    if (allowed) {
      for (const entry of result.snoozedByChat ?? []) {
        if (
          allowed.has(normalize(entry.chatId)) &&
          (nextWakeAt === undefined || entry.wakeAt < nextWakeAt)
        ) {
          nextWakeAt = entry.wakeAt
        }
      }
    } else {
      nextWakeAt = result.nextWakeAt
    }
    if (cacheKey !== null) {
      if (nextWakeAt !== undefined) {
        const cache = byBot ?? new Map<string, number>()
        cache.set(cacheKey, nextWakeAt)
        if (!byBot) {
          lastNeedsYouWakeBySource.set(source, cache)
        }
      } else {
        byBot?.delete(cacheKey)
      }
    }
    const nextWakeInMs = allowed
      ? nextWakeAt !== undefined
        ? Math.max(0, nextWakeAt - now)
        : undefined
      : (result.nextWakeInMs ??
        (nextWakeAt !== undefined ? Math.max(0, nextWakeAt - now) : undefined))
    return {
      chatIds,
      ...(nextWakeAt !== undefined ? { nextWakeAt } : {}),
      ...(nextWakeInMs !== undefined ? { nextWakeInMs } : {})
    }
  }
  console.error('[bots] failed to read needs_you items for the chats tree:', outcome.error)
  const prevWake = cacheKey !== null ? byBot?.get(cacheKey) : undefined
  if (prevWake !== undefined && prevWake > now) {
    return {
      chatIds: [],
      nextWakeAt: prevWake,
      nextWakeInMs: Math.min(prevWake - now, ITEMS_READ_RETRY_WAKE_MS),
      retryFallback: true
    }
  }
  return {
    chatIds: [],
    nextWakeInMs: ITEMS_READ_RETRY_WAKE_MS,
    retryFallback: true
  }
}

/** Marks `itemNeedsYou` on kept chats whose root id holds an open, unsnoozed `needs_you` item. */
export function applyChatNeedsYou(
  chats: BotChatHostFacts[],
  chatIds: readonly string[]
): BotChatHostFacts[] {
  if (chatIds.length === 0) {
    return chats
  }
  const marked = new Set(chatIds)
  return chats.map((chat) =>
    marked.has(chat.chatId) ? { ...chat, itemNeedsYou: true as const } : chat
  )
}

/** Recomputes remaining ms at return time so async host work does not delay snooze wake-up. */
export function resolveChatTreeNeedsYouWake(
  needsYouItems: BotChatNeedsYouItems,
  returnNow: number
): { itemNeedsYouWakeAt?: number; itemNeedsYouWakeInMs?: number } {
  if (needsYouItems.retryFallback) {
    if (needsYouItems.nextWakeAt !== undefined && needsYouItems.nextWakeAt > returnNow) {
      return {
        itemNeedsYouWakeAt: needsYouItems.nextWakeAt,
        itemNeedsYouWakeInMs: Math.min(
          needsYouItems.nextWakeAt - returnNow,
          ITEMS_READ_RETRY_WAKE_MS
        )
      }
    }
    return {
      itemNeedsYouWakeAt: returnNow + ITEMS_READ_RETRY_WAKE_MS,
      itemNeedsYouWakeInMs: ITEMS_READ_RETRY_WAKE_MS
    }
  }
  if (needsYouItems.nextWakeAt !== undefined) {
    return {
      itemNeedsYouWakeAt: needsYouItems.nextWakeAt,
      itemNeedsYouWakeInMs: Math.max(0, needsYouItems.nextWakeAt - returnNow)
    }
  }
  if (needsYouItems.nextWakeInMs !== undefined) {
    return { itemNeedsYouWakeInMs: Math.max(0, needsYouItems.nextWakeInMs) }
  }
  return {}
}

export function handedWorker(row: ReturnType<typeof handedAgentRows>[number]): BotChatTreeWorker {
  const state: BotChatTreeWorker['state'] =
    row.dot === 'permission' || row.dot === 'blocked' || row.dot === 'waiting'
      ? 'needs-you'
      : row.dot === 'unverifiable'
        ? 'unreachable'
        : 'running'
  return {
    key: row.key,
    title: row.title,
    state,
    ...(row.dot === 'idle' ? { idle: true as const } : {}),
    ...(row.dot === 'monitoring' ? { waitsOnBackground: true as const } : {}),
    startedAt: row.at,
    ...(row.workspaceId ? { worktreeId: row.workspaceId } : {}),
    ...(row.paneKey ? { paneKey: row.paneKey } : {}),
    note: 'handed-over',
    ...(row.hostId ? { hostId: row.hostId } : {})
  }
}

/** The base's chats as a read shows them: each with its live status, tab, read state and seen mark,
 *  then the automation runs that have no chat of their own. */
export function overlayBotChats(
  chats: readonly BotChatBaseChat[],
  inputs: BotChatInputs,
  live: {
    rowByPaneKey: ReadonlyMap<string, AgentStatusIpcPayload>
    isUnread: BotChatUnread | undefined
    /** Each chat's tab title, by chat. */
    tabTitles: ReadonlyMap<string, string>
    tabbed: ReadonlySet<string>
    unseen: ReadonlySet<string>
  }
): BotChatHostFacts[] {
  const shown = chats.filter((chat) => !chat.empty || live.tabbed.has(chat.chatId))
  return [
    ...shown.map((chat): BotChatHostFacts => {
      const status = live.rowByPaneKey.get(chat.paneKey)
      const turnDoneAt = status?.state === 'done' ? agentAttentionTurnAt(status) : 0
      return {
        chatId: chat.chatId,
        ...(chat.whoseHome ? { whoseHome: chat.whoseHome } : {}),
        title: chat.whoseHome ? chat.title : live.tabTitles.get(chat.chatId) || chat.title,
        origin: chat.origin,
        ...(chat.originLabel ? { originLabel: chat.originLabel } : {}),
        ...chatLive(status),
        ...(chat.liveSessionId ? { liveSessionId: chat.liveSessionId } : {}),
        lastActiveAt: chat.lastActiveAt,
        unread: live.isUnread?.(chat.paneKey, status) ?? false,
        ...(turnDoneAt ? { turnDone: { paneKey: chat.paneKey, at: turnDoneAt } } : {}),
        closed: chat.closed,
        ...(chat.closed ? { closedAt: chat.lastActiveAt } : {}),
        ...(chat.preview ? { preview: chat.preview } : {}),
        tab: live.tabbed.has(chat.chatId),
        ...(live.unseen.has(chat.chatId) ? { unseen: true } : {})
      }
    }),
    ...terminalRunChats(inputs.runs, inputs.automationById, live.rowByPaneKey)
  ]
}
