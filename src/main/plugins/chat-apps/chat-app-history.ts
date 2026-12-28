import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'

/** As for Lark: an answer never waits longer for what was said before. */
const HISTORY_MS = 2_000
const MOST_MESSAGES = 20

/** What was said right before a message, oldest first; undefined if the app cannot tell, null if it
 *  did not in time. `since`: without what this account wrote last there and all before that. */
export async function readChatAppHistory(
  live: Pick<PluginChatConnection, 'can' | 'history'> | undefined,
  { id: before, chat, thread, sentAt = Infinity }: ChatIncoming,
  me: string,
  since: boolean
): Promise<ChatIncoming[] | null | undefined> {
  if (!live?.can.includes('history')) {
    return undefined
  }
  const from = { chat: chat.id, ...(thread ? { thread } : {}), before }
  const result = await live.history(from, MOST_MESSAGES, AbortSignal.timeout(HISTORY_MS))
  if (result.kind !== 'done' || !result.messages) {
    return null
  }
  const messages = result.messages
    .filter((message) => message.id !== before && (message.sentAt ?? 0) <= sentAt)
    .slice(-MOST_MESSAGES)
  return since
    ? messages.slice(messages.findLastIndex(({ sender }) => sender.id === me) + 1)
    : messages
}
