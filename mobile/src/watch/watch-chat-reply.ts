import { watchBotChatId, watchChatKey, watchSessionKey } from './watch-chat-address'
import type { WatchSnapshotChat } from './watch-snapshot'
import { structuredSessionOperationId } from '../session/native-chat/agent-session/structured-session-operation-id'
import { openMobileNativeChatSendBudget } from '../session/native-chat/composer/delivery/mobile-native-chat-send'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { readWatchBotChat } from './watch-bot-activity'
import type { WatchSendResult, WatchThreadTarget } from './watch-gateway'
import { sendWatchStructuredChat } from './watch-structured-chat-send'

export async function resolveWatchChat(
  client: RpcClient,
  target: WatchThreadTarget
): Promise<{ kind: 'live'; sessionId: string } | { kind: 'missing' | 'unavailable' }> {
  return target.botChat
    ? readWatchBotChat(client, target.botChat, 2_500)
    : { kind: 'live', sessionId: target.id }
}

export async function sendWatchChatReply(
  client: RpcClient,
  target: WatchThreadTarget,
  text: string,
  resolved: (sessionId: string) => void
): Promise<WatchSendResult> {
  const deadline = openMobileNativeChatSendBudget()
  const clientMessageId = structuredSessionOperationId()
  for (let attempt = 0; attempt < 2; attempt++) {
    const chat = await resolveWatchChat(client, target)
    if (chat.kind !== 'live') {
      return { outcome: chat.kind === 'missing' ? 'not-found' : 'unavailable' }
    }
    resolved(chat.sessionId)
    const result = await sendWatchStructuredChat({
      client,
      sessionId: chat.sessionId,
      text,
      clientMessageId,
      deadline
    })
    // An unconfirmed delivery could already have written to the conversation.
    if (result.outcome !== 'no-fence' && result.outcome !== 'stale-target') {
      return result
    }
  }
  return { outcome: 'unavailable', detail: 'The conversation is reconnecting. Try again.' }
}

function withPreviousSessions(next: WatchSnapshotChat, previous: WatchSnapshotChat) {
  const ids = [previous.sessionId, ...(previous.previousSessionIds ?? [])]
  return {
    ...next,
    previousSessionIds: [...new Set(ids.filter((id) => id !== next.sessionId))].slice(0, 4)
  }
}

export function preserveWatchChatAliases(
  chats: WatchSnapshotChat[],
  previous: WatchSnapshotChat[] = []
): WatchSnapshotChat[] {
  const byKey = new Map(previous.map((chat) => [watchChatKey(chat), chat]))
  return chats.map((chat) => {
    const old = byKey.get(watchChatKey(chat))
    return old ? withPreviousSessions(chat, old) : chat
  })
}

export function rememberWatchChatSession(
  chats: WatchSnapshotChat[] | undefined,
  target: WatchThreadTarget,
  sessionId: string
) {
  if (!target.botChat || !chats) {
    return
  }
  const key = watchSessionKey(target.hostId, 'chat', watchBotChatId(target.botChat))
  const index = chats.findIndex((chat) => watchChatKey(chat) === key)
  const chat = chats[index]
  if (chat && chat.sessionId !== sessionId) {
    chats[index] = withPreviousSessions({ ...chat, sessionId }, chat)
  }
}
