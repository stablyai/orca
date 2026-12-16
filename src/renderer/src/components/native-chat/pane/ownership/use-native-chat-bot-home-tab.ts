import { useCallback } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { workspaceTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { useBotForChatTab } from '@/components/bots/bot-workspace'
import { isBotHomeTab } from '../../../../../../shared/bots/bot-home-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

/** Whether this chat is a bot's Home: the tab that stays open for the bot's life,
 *  so /resume opens its pick beside it instead of replacing it. */
export function useNativeChatBotHomeTab(tabId: string, worktreeId: string | null): boolean {
  const selectTab = useCallback(
    (tabs: readonly Tab[] | undefined) => workspaceTabById(tabs, tabId),
    [tabId]
  )
  const tab = useAppStoreEntry('unifiedTabsByWorktree', worktreeId, selectTab)
  const bot = useBotForChatTab(worktreeId, tab?.executionHostId)
  return tab !== undefined && isBotHomeTab(tab, bot)
}
