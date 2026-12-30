// One bot's chats in named folders, saved on this device as Bot Folders are, one key per bot. Members
// are chat ids, which stay the same through /clear. A chat missing from a read keeps its place: its
// host may be offline or still loading, so only a move or a delete made here takes it out.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { saveFolders } from './bot-folder-storage'
import { moveToFolder, type BotFolder } from './bot-sidebar-folders'

const KEY_PREFIX = 'orca.botChatFolders.v1:'

export function botChatFolderKey(bot: BotRef): string {
  return `${KEY_PREFIX}${botRefKey(bot)}`
}

/** Home Chats, the viewer's and other people's, stay out of folders. */
export function botChatCanBeFiled(chat: BotChatTreeChat): boolean {
  return chat.origin !== 'home' && chat.homeOf === undefined
}

export function moveBotChats(
  storageKey: string,
  chatIds: readonly string[],
  folder: string | null
): void {
  void saveFolders((layout) => moveToFolder(layout, chatIds, { folder }), { storageKey })
}

export function setBotChatFolderFolded(
  storageKey: string,
  id: string,
  folded: boolean
): Promise<boolean> {
  return saveFolders(
    (layout) => ({
      ...layout,
      folders: layout.folders.map((f) => (f.id === id ? { ...f, folded } : f))
    }),
    { storageKey }
  )
}

/** After the bot is deleted. */
export function forgetBotChatFolders(bot: BotRef): void {
  void saveFolders(() => ({ folders: [], loose: [] }), {
    storageKey: botChatFolderKey(bot),
    recoverOnCreate: true
  })
}

/** After the chat is deleted, from any list. */
export function forgetFiledBotChat(chatId: string): void {
  try {
    for (const storageKey of Object.keys(localStorage)) {
      if (storageKey.startsWith(KEY_PREFIX) && !storageKey.endsWith('.invalid')) {
        moveBotChats(storageKey, [chatId], null)
      }
    }
  } catch {
    // Without storage there are no folders to clean.
  }
}

export type FiledBotChats<T> = { folder: BotFolder; views: T[] }

/** The listed chats by folder; the rest stay `loose`, in the order given. */
export function splitFiledBotChats<T extends { chat: BotChatTreeChat }>(
  views: T[],
  folders: readonly BotFolder[]
): { filed: FiledBotChats<T>[]; loose: T[] } {
  if (folders.length === 0) {
    return { filed: [], loose: views }
  }
  const filed = folders.map((folder) => {
    const keys = new Set(folder.keys)
    return {
      folder,
      views: views.filter(({ chat }) => keys.has(chat.chatId) && botChatCanBeFiled(chat))
    }
  })
  const taken = new Set(filed.flatMap((each) => each.views))
  return { filed, loose: views.filter((view) => !taken.has(view)) }
}
