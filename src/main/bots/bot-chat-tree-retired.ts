// A bot's failed attempts its Tasks have retried since: the tree no longer lists them, and tells each
// chat which ones went so a page read earlier drops them too.
import type { BotChatTreePlaced } from '../../shared/bots/bot-chat-tree-model'
import { retriedFailures } from '../../shared/bots/bot-chat-tree-shown'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readTaskAttempts } from '../runtime/orchestration/db/dispatch-context/task-attempts'

/** The bot's failed attempts whose Task ran a newer attempt since. One read covers every failed Task;
 *  a newer attempt whose chat was deleted, the bot's or another's, leaves the failure showing. */
export function retiredFailures(
  host: { db: () => OrchestrationDb; chatDeleted?: (sessionId: string) => boolean },
  shown: readonly BotChatTreePlaced[],
  deleted: ReadonlySet<string>
): Set<string> {
  const failedTasks = shown.flatMap(({ dispatch }) =>
    dispatch.failed && dispatch.taskId ? [dispatch.taskId] : []
  )
  if (failedTasks.length === 0) {
    return new Set()
  }
  try {
    return retriedFailures(
      shown,
      readTaskAttempts(host.db(), failedTasks),
      (attempt) =>
        deleted.has(attempt.id) ||
        Boolean(attempt.workerSessionId && host.chatDeleted?.(attempt.workerSessionId))
    )
  } catch (error) {
    // An unreadable record leaves every failure showing, as before.
    console.error('[bots] failed to read the attempts for the chats tree:', error)
    return new Set()
  }
}

/** Each chat's retired rows by key: a Task's earlier failed attempts, which its circuit breaker caps. */
export function retiredKeysByChat(
  shown: readonly BotChatTreePlaced[],
  retired: ReadonlySet<string>
): Map<string, string[]> {
  const byChat = new Map<string, string[]>()
  for (const { dispatch, chatId } of shown) {
    if (retired.has(dispatch.id)) {
      const keys = byChat.get(chatId) ?? []
      keys.push(`worker:${dispatch.id}`)
      byChat.set(chatId, keys)
    }
  }
  return byChat
}
