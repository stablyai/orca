import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'

/** Leaves Settings for the bot's Chat with `draft` typed, unsent: hooks are made and changed there. */
export function askBotInChat(bot: Bot, draft: string): void {
  const { activeView, closeSettingsPage, setBotPageChatHidden } = useAppStore.getState()
  if (activeView === 'settings') {
    closeSettingsPage()
  }
  setBotPageChatHidden(folderWorkspaceKey(bot.folderWorkspaceId), false)
  void openBotHomeTab(bot, { draft })
}
