// A bot's chats as a read shows them: its base's chats with live status, tabs, read state and seen
// marks laid over them, read fresh on every read.
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { handedAgentRows } from '../../../shared/bots/work/bot-activity-handed-agents'
import type { BotChatTreeWorker } from '../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotChatHostFacts } from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import type { BotChatBaseChat, BotChatInputs } from './bot-chat-tree-base'
import { chatLive, terminalRunChats, type BotChatUnread } from './bot-chat-tree-rows'

/** Retry wake delay when reading `bot-items` fails, keeping the chat tree available while recovering. */
export const ITEMS_READ_RETRY_WAKE_MS = 5_000

export type BotChatNeedsYouItems = {
  chatIds: readonly string[]
  nextWakeAt?: number
  nextWakeInMs?: number
}

const lastNeedsYouWakeBySource = new WeakMap<object, Map<string, number>>()

/** Reads `needsYouItems` while preserving chat-tree availability and a wake hint on transient failure. */
export async function readChatTreeNeedsYouItems(
  source: object,
  botId: string,
  read: ((botId: string) => Promise<BotChatNeedsYouItems>) | undefined,
  now: number
): Promise<BotChatNeedsYouItems> {
  if (!read) {
    return { chatIds: [] }
  }
  const byBot = lastNeedsYouWakeBySource.get(source)
  try {
    const result = await read(botId)
    if (result.nextWakeAt !== undefined) {
      const cache = byBot ?? new Map<string, number>()
      cache.set(botId, result.nextWakeAt)
      if (!byBot) {
        lastNeedsYouWakeBySource.set(source, cache)
      }
    } else {
      byBot?.delete(botId)
    }
    const nextWakeInMs =
      result.nextWakeInMs ??
      (result.nextWakeAt !== undefined ? Math.max(0, result.nextWakeAt - now) : undefined)
    return {
      chatIds: result.chatIds,
      ...(result.nextWakeAt !== undefined ? { nextWakeAt: result.nextWakeAt } : {}),
      ...(nextWakeInMs !== undefined ? { nextWakeInMs } : {})
    }
  } catch (error) {
    console.error('[bots] failed to read needs_you items for the chats tree:', error)
    const prevWake = byBot?.get(botId)
    const retryMs =
      prevWake !== undefined && prevWake > now
        ? Math.min(prevWake - now, ITEMS_READ_RETRY_WAKE_MS)
        : ITEMS_READ_RETRY_WAKE_MS
    return {
      chatIds: [],
      nextWakeAt: prevWake !== undefined && prevWake > now ? prevWake : now + retryMs,
      nextWakeInMs: retryMs
    }
  }
}

export function handedWorker(row: ReturnType<typeof handedAgentRows>[number]): BotChatTreeWorker {
  return {
    key: row.key,
    title: row.title,
    state:
      row.dot === 'permission' || row.dot === 'blocked' || row.dot === 'waiting'
        ? 'needs-you'
        : 'running',
    ...(row.dot === 'idle' ? { idle: true as const } : {}),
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
    itemNeedsYou?: ReadonlySet<string>
  }
): BotChatHostFacts[] {
  const shown = chats.filter((chat) => !chat.empty || live.tabbed.has(chat.chatId))
  return [
    ...shown.map((chat): BotChatHostFacts => {
      const status = live.rowByPaneKey.get(chat.paneKey)
      return {
        chatId: chat.chatId,
        ...(chat.whoseHome ? { whoseHome: chat.whoseHome } : {}),
        title: chat.whoseHome ? chat.title : live.tabTitles.get(chat.chatId) || chat.title,
        origin: chat.origin,
        ...(chat.originLabel ? { originLabel: chat.originLabel } : {}),
        live: chatLive(status),
        ...(live.itemNeedsYou?.has(chat.chatId) ? { itemNeedsYou: true } : {}),
        ...(chat.liveSessionId ? { liveSessionId: chat.liveSessionId } : {}),
        lastActiveAt: chat.lastActiveAt,
        unread: live.isUnread?.(chat.paneKey, status) ?? false,
        ...(status?.state === 'done' && status.stateStartedAt
          ? { turnDone: { paneKey: chat.paneKey, at: status.stateStartedAt } }
          : {}),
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
