// Which bot a session works for. A chat is a bot's by Orca's own rules: its main chat, a conversation
// the workspace links to that bot, or any chat in the bot's own home on its host (its side chats, as
// the tab bar has them), checked against that host's own records; a terminal session takes the bot of
// the folder it runs in, as the sidebar does.
import { botOwnsChatSession } from '../../../../../shared/bots/bot-chat-identity'
import { isBotHome, type BotHomeOwner } from '../../../../../shared/bots/bot-homes'
import type { Bot } from '../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { HotelResidentBot } from './hotel-residents'

export type HotelBotSubject = { hostId: string; worktreeId: string; chatSessionId: string | null }

type HotelFolder = Pick<FolderWorkspace, 'id' | 'connectionId' | 'executionHostId'>

export function attributeHotelBot(args: {
  subject: HotelBotSubject
  bots: readonly (Pick<Bot, 'id' | 'name' | 'avatarColor' | 'chatSessionId'> & BotHomeOwner)[]
  /** The folder workspace this subject runs in, on its own host, when it runs in one. */
  folder: (HotelFolder & Pick<FolderWorkspace, 'externalConversations'>) | undefined
  /** Folders the subject's workspace nests beneath, nearest first. */
  ancestors: readonly HotelFolder[]
}): HotelResidentBot | undefined {
  const { subject, bots, folder } = args
  const onHost = bots.filter((bot) => bot.hostId === subject.hostId)
  const homeOf = (folders: readonly (HotelFolder | undefined)[]) =>
    folders
      .filter((candidate) => candidate !== undefined)
      .flatMap((candidate) => onHost.filter((bot) => isBotHome(candidate, bot)))[0]
  // A chat in a bot's home is that bot's, but never one nested in a folder beneath it.
  const owner = subject.chatSessionId
    ? (onHost.find((bot) =>
        botOwnsChatSession(bot, subject.chatSessionId, folder?.externalConversations ?? [])
      ) ?? homeOf([folder]))
    : homeOf([folder, ...args.ancestors])
  return owner
    ? { id: owner.id, name: owner.name, ...(owner.avatarColor ? { color: owner.avatarColor } : {}) }
    : undefined
}

/** The bot whose home this folder workspace is, on the same host, if any. */
export function hotelBotHomeOf<B extends BotHomeOwner>(args: {
  hostId: string
  bots: readonly B[]
  folder: Pick<FolderWorkspace, 'id' | 'connectionId' | 'executionHostId'> | undefined
}): B | undefined {
  const { folder } = args
  return folder
    ? args.bots.find((bot) => bot.hostId === args.hostId && isBotHome(folder, bot))
    : undefined
}
