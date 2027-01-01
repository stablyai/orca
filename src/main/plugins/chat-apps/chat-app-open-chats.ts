import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'

const CLOSED = {
  kind: 'never' as const,
  why: 'refused' as const,
  text: 'Somebody joined this chat of two, so Orca stopped there.'
}

/** The one way out to a chat: nothing goes to a chat of two that somebody joined, whatever still
 *  belongs to it. Nothing may wait between this look and the call. What only takes something away may
 *  go anywhere. `closes`: closes a chat of two that the app calls a group now. */
export function toOpenChats(
  connection: PluginChatConnection,
  isClosed: (chat: string) => boolean,
  closes: (chat: ChatIncoming['chat']) => Promise<unknown>
): PluginChatConnection {
  const to = <Said>(chat: string, call: () => Promise<Said>) =>
    isClosed(chat) ? Promise.resolve(CLOSED) : call()
  return {
    ...connection,
    send: (post) => to(post.chat, () => connection.send(post)),
    edit: (at, change) => to(at.chat, () => connection.edit(at, change)),
    busy: (at, on) => (on ? to(at.chat, () => connection.busy(at, on)) : connection.busy(at, on)),
    download: (file, signal) => to(file.at.chat, () => connection.download(file, signal)),
    history: (asked, signal) => to(asked.chat, () => connection.history(asked, signal)),
    isMember: (asked, signal) => to(asked.chat, () => connection.isMember(asked, signal)),
    find: async (asked, signal) => {
      const said = await connection.find(asked, signal)
      // Also one that could not be saved is closed until Orca quits.
      await Promise.allSettled((said.kind === 'done' ? (said.chats ?? []) : []).map(closes))
      return said
    }
  }
}
