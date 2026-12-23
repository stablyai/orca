import { useCallback, useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import { botChatFoldKey, type BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { botSidebarListedChats } from '../../../../shared/bots/bot-sidebar-chat-groups'

export function useBotSidebarChatFolds(
  bot: Bot,
  chats: readonly BotChatTreeChat[],
  pendingHomeRename: boolean
) {
  // Only this bot's chats' folds, so a fold anywhere else re-renders nothing here.
  // Only the chats it lists, keyed once per chat list, not on every store write the selector runs for.
  const listed = useMemo(() => botSidebarListedChats(chats), [chats])
  const foldKeys = useMemo(
    () =>
      listed.map((chat) => ({
        key: botChatFoldKey(bot.hostId, bot.id, chat.chatId),
        home: chat.origin === 'home' ? botChatFoldKey(bot.hostId, bot.id, '') : null
      })),
    [listed, bot.hostId, bot.id]
  )
  const folds = useAppStoreFields(
    ['botChatFolds'],
    useShallow((s) =>
      foldKeys.map(
        ({ key, home }) => s.botChatFolds[key] ?? (home ? s.botChatFolds[home] : undefined)
      )
    )
  )
  // The reveal ends as the editor takes over. Neither should overwrite a saved Home fold.
  const [homeEditors, setHomeEditors] = useState(0)
  const editingHome = pendingHomeRename || homeEditors > 0
  const reportHomeEditing = useCallback((editing: boolean) => {
    setHomeEditors((count) => count + (editing ? 1 : -1))
  }, [])
  const foldById = useMemo(
    () =>
      new Map(
        listed.map((chat, index) => [
          chat.chatId,
          editingHome && chat.origin === 'home' ? ('open' as const) : folds[index]
        ])
      ),
    [listed, folds, editingHome]
  )
  return { foldById, reportHomeEditing }
}
