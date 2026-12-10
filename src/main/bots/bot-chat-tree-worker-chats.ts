import type { placeBotChatDispatches } from '../../shared/bots/bot-chat-tree-model'

/** A worker started in the bot's home runs in a chat there too; it lists once, as the worker row under
 *  the chat that started it, unless workers of its own sit under it or the owner kept it (open tab, own name). The omitted chats are kept for search. */
export function partitionWorkerChats<T extends { chatId: string }>(
  chats: readonly T[],
  placed: ReturnType<typeof placeBotChatDispatches>,
  rootOf: (sessionId: string) => string,
  kept: ReadonlySet<string>
): { shown: T[]; hidden: T[] } {
  const workerChats = new Set(
    placed.flatMap(({ dispatch, chatId }) => {
      const own = dispatch.workerSessionId ? rootOf(dispatch.workerSessionId) : null
      return own && own !== chatId ? [own] : []
    })
  )
  const starters = new Set(placed.map(({ chatId }) => chatId))
  const shown: T[] = []
  const hidden: T[] = []
  for (const chat of chats) {
    if (!workerChats.has(chat.chatId) || starters.has(chat.chatId) || kept.has(chat.chatId)) {
      shown.push(chat)
    } else {
      hidden.push(chat)
    }
  }
  return { shown, hidden }
}
