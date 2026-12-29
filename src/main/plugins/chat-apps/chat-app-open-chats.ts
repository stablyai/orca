import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppStateStore } from './chat-app-state-store'

const CLOSED = {
  kind: 'never' as const,
  why: 'refused' as const,
  text: 'Somebody joined this chat of two, so what was private stays in Orca.'
}

/** The one way out to a chat. A chat of two that somebody joined is closed: whatever still belongs to
 *  it goes nowhere. The group it became is another chat for Orca, and only here gets the id that the
 *  app knows. Nothing may wait between this look and the call. */
export function toOpenChats(
  connection: PluginChatConnection,
  state: Pick<ChatAppStateStore, 'inApp' | 'inOrca'>,
  account: string
): PluginChatConnection {
  const open = <At extends { chat: string }, Said>(at: At, call: (there: At) => Promise<Said>) => {
    const chat = state.inApp(account, at.chat)
    return chat === null ? Promise.resolve(CLOSED) : call({ ...at, chat })
  }
  // What only takes something away may go anywhere.
  const still = <At extends { chat: string }>(at: At): At => ({
    ...at,
    chat: state.inApp(account, at.chat) ?? at.chat
  })
  return {
    ...connection,
    send: (post) => open(post, connection.send),
    edit: (at, change) => open(at, (there) => connection.edit(there, change)),
    remove: (at) => connection.remove(still(at)),
    busy: (at, on) =>
      on ? open(at, (there) => connection.busy(there, on)) : connection.busy(still(at), on),
    download: (file, signal) => open(file.at, (at) => connection.download({ ...file, at }, signal)),
    // The app may still show the bot what only two people read.
    history: (asked, signal) =>
      state.inApp(account, asked.chat) === asked.chat
        ? connection.history(asked, signal)
        : Promise.resolve(CLOSED),
    isMember: (asked, signal) => open(asked, (there) => connection.isMember(there, signal)),
    openDirect: async (asked, signal) => {
      const said = await connection.openDirect(asked, signal)
      const isOver = said.kind === 'done' && said.chat && state.inApp(account, said.chat) === null
      return isOver ? CLOSED : said
    },
    find: async (asked, signal) => {
      const said = await connection.find(asked, signal)
      return said.kind === 'done'
        ? { ...said, chats: said.chats?.map((chat) => state.inOrca(account, chat)) }
        : said
    }
  }
}
