import type { WatchFeedItem } from './watch-contract'
import type { WatchGatewaySources } from './watch-gateway'
import {
  parseWatchSessionKey,
  watchBotChatAddress,
  watchChatKey,
  watchSessionKey,
  type WatchBotChatAddress
} from './watch-chat-address'
import type { WatchSnapshotChat, WatchSnapshotTerminal } from './watch-snapshot'
import { isNativeChatSupportedAgent } from '../../../src/shared/native-chat/native-chat-agent-support'

export type WatchThreadTarget = NonNullable<ReturnType<typeof parseWatchSessionKey>> & {
  botChat?: WatchBotChatAddress
  workspaceId?: string
  agent?: string
  providerSession?: WatchSnapshotTerminal['providerSession']
  canStop?: boolean
}

export function findLiveWatchThread(
  sources: WatchGatewaySources,
  key: string
): WatchThreadTarget | null {
  const parsed = parseWatchSessionKey(key)
  if (!parsed) {
    return null
  }
  if (parsed.kind === 'item') {
    const item = sources.items?.find((item) => item.key === key)
    return item ? { ...parsed, workspaceId: item.workspaceId } : null
  }
  if (parsed.kind === 'chat') {
    const chat = sources.chats.find(
      (session) =>
        watchChatKey(session) === key ||
        (session.hostId === parsed.hostId &&
          (session.sessionId === parsed.id || session.previousSessionIds?.includes(parsed.id)))
    )
    const botChat = chat?.botChat ?? watchBotChatAddress(parsed.id)
    if (!chat) {
      return botChat ? { ...parsed, botChat } : null
    }
    return {
      ...parsed,
      id: chat.sessionId,
      ...(botChat ? { botChat } : {}),
      workspaceId: chat.workspaceId,
      canStop: chat.projectedStatus === 'working'
    }
  }
  const terminal = sources.terminals.find(
    (session) =>
      !session.structuredHostOwned &&
      session.hostId === parsed.hostId &&
      session.paneKey === parsed.id
  )
  return terminal
    ? {
        ...parsed,
        workspaceId: terminal.workspaceId,
        agent: terminal.agent,
        canStop: terminal.state === 'working' && isNativeChatSupportedAgent(terminal.agent),
        providerSession: terminal.providerSession
      }
    : null
}

export function mergeWatchThreadChats(
  live: readonly WatchSnapshotChat[],
  activity: readonly WatchSnapshotChat[],
  feed: readonly WatchFeedItem[]
): WatchSnapshotChat[] {
  const botAliases = new Set(
    activity.flatMap((chat) =>
      (chat.previousSessionIds ?? []).map((id) => watchSessionKey(chat.hostId, 'chat', id))
    )
  )
  const chats = new Map(
    activity.map((chat) => [watchSessionKey(chat.hostId, 'chat', chat.sessionId), chat])
  )
  for (const chat of live) {
    const key = watchSessionKey(chat.hostId, 'chat', chat.sessionId)
    if (!botAliases.has(key)) {
      chats.set(key, { ...chats.get(key), ...chat })
    }
  }
  for (const { sessionKey, workspaceId, title, at } of feed) {
    const target = sessionKey && parseWatchSessionKey(sessionKey)
    if (
      sessionKey &&
      target &&
      target.kind === 'chat' &&
      workspaceId &&
      !chats.has(sessionKey) &&
      !botAliases.has(sessionKey)
    ) {
      chats.set(sessionKey, {
        hostId: target.hostId,
        sessionId: target.id,
        workspaceId,
        workspaceName: workspaceId,
        conversationName: title,
        agent: 'Agent',
        updatedAt: at,
        projectedStatus: null
      })
    }
  }
  return [...chats.values()]
}
