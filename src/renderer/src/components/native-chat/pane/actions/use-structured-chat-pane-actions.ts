import { useWorkspacePaneExpansion } from '@/components/tab-group/expanded-tab-group'
import { useMemo } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useTabGroupTabCloseCommands } from '../../../tab-group/workspace-model/useTabGroupTabCloseCommands'
import { runNativeChatSplitTarget } from '../routing/native-chat-layout-actions'
import { useBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { isBotHomeTab } from '#shared/bots/chats/bot-home-tab'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { useTranslate } from '@/i18n/use-translate'

const EMPTY_TABS: Tab[] = []
const EMPTY_GROUPS: TabGroup[] = []

/** A bot's Home stays open, as its tab's close is locked; a pinned tab closes only as one of several groups. */
function canCloseChatPane(groupCount: number, tab: Tab | undefined, lockedHome: boolean): boolean {
  if (!tab || lockedHome) {
    return false
  }
  return groupCount > 1 || !tab.isPinned
}

export function useStructuredChatPaneActions(tabId: string, worktreeId: string, groupId: string) {
  const t = useTranslate()
  const tabs = useAppStoreEntry('unifiedTabsByWorktree', worktreeId, (value) => value ?? EMPTY_TABS)
  const groups = useAppStoreEntry('groupsByWorktree', worktreeId, (value) => value ?? EMPTY_GROUPS)
  const groupTabs = useMemo(() => tabs.filter((tab) => tab.groupId === groupId), [tabs, groupId])
  const tab = groupTabs.find((candidate) => candidate.id === tabId)
  // The row's test, on a subscribed catalog: the close command asks the same, so the pane never
  // offers a close that does nothing.
  const bot = useBotForChatTab(worktreeId, tab?.executionHostId)
  const lockedHome = tab !== undefined && isBotHomeTab(tab, bot)
  const { closeItem } = useTabGroupTabCloseCommands({ worktreeId })
  const expansion = useWorkspacePaneExpansion(worktreeId, tab?.id)
  const closeLabel =
    groups.length < 2 || groupTabs.length > 1
      ? t('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab')
      : t('auto.components.terminal.pane.TerminalContextMenu.8c17d6786d', 'Close Pane')
  return {
    onSplitRight: () =>
      runNativeChatSplitTarget({ kind: 'workspace-tab', unifiedTabId: tabId, groupId }, 'right'),
    onSplitDown: () =>
      runNativeChatSplitTarget({ kind: 'workspace-tab', unifiedTabId: tabId, groupId }, 'down'),
    lockedHome,
    hasFocusTarget: () =>
      groups.some(
        (group) =>
          group.id !== groupId &&
          tabs.some(
            (candidate) =>
              candidate.id === group.activeTabId &&
              (candidate.contentType === 'terminal' || candidate.contentType === 'agent-session')
          )
      ),
    expansion,
    close: canCloseChatPane(groups.length, tab, lockedHome)
      ? { label: closeLabel, binding: 'tab.close' as const, run: () => closeItem(tabId) }
      : undefined
  }
}
