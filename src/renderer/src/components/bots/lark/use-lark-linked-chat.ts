// The newest chat a Lark app has linked, for the connector row's Open conversation button.
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { isHome } from '../../../../../shared/bots/bot-homes'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'

export function useLarkLinkedChat(bot: Bot, app: BotLarkApp): string | null {
  return useAppStore((state) => {
    const home = selectFolderWorkspaces(state).find((workspace) => isHome(workspace, [bot]))
    return (
      home?.externalConversations
        ?.filter(
          (entry) =>
            entry.source === 'lark' &&
            entry.externalId.startsWith(`${app.appId}:`) &&
            (!entry.bot || (entry.bot.kind === 'bot' && entry.bot.botId === bot.id))
        )
        .sort((a, b) => b.createdAt - a.createdAt)[0]?.sessionId ?? null
    )
  })
}
