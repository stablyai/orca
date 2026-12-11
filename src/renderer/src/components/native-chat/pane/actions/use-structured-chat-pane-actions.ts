import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { useTabGroupTabCloseCommands } from '../../../tab-group/workspace-model/useTabGroupTabCloseCommands'
import { runNativeChatSplitTarget } from '../routing/native-chat-layout-actions'
import { useBotForChatTab } from '../../../bots/bot-workspace'
import { isBotHomeTab } from '../../../../../../shared/bots/bot-home-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useTranslate } from '@/i18n/use-translate'

/** A bot's Home stays open, as its tab's close is locked; a pinned tab closes only as one of several groups. */
export function canCloseChatPane(
  groupCount: number,
  tab: Pick<Tab, 'isPinned'> | undefined,
  lockedHome: boolean
): boolean {
  if (lockedHome) {
    return false
  }
  return groupCount > 1 || !tab?.isPinned
}

export function useStructuredChatPaneActions(tabId: string, worktreeId: string, groupId: string) {
  const t = useTranslate()
  const { groupCount, groupTabCount, hasTab, isPinned, executionHostId, entityId, contentType } =
    useAppStore(
      useShallow((state) => {
        const tabs = state.unifiedTabsByWorktree[worktreeId]
        const groups = state.groupsByWorktree[worktreeId]
        let count = 0
        let matched: Tab | undefined
        if (tabs) {
          for (const candidate of tabs) {
            if (candidate.groupId === groupId) {
              count += 1
              if (candidate.id === tabId) {
                matched = candidate
              }
            }
          }
        }
        return {
          groupCount: groups?.length ?? 0,
          groupTabCount: count,
          hasTab: matched !== undefined,
          isPinned: matched?.isPinned === true,
          executionHostId: matched?.executionHostId,
          entityId: matched?.entityId,
          contentType: matched?.contentType
        }
      })
    )
  // The row's test, on a subscribed catalog: the close command asks the same, so the pane never
  // offers a close that does nothing.
  const bot = useBotForChatTab(worktreeId, executionHostId)
  const lockedHome =
    hasTab && contentType !== undefined && entityId !== undefined
      ? isBotHomeTab({ contentType, entityId }, bot)
      : false
  const { closeItem } = useTabGroupTabCloseCommands({ worktreeId })
  const closeLabel =
    groupCount < 2 || groupTabCount > 1
      ? t('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab')
      : t('auto.components.terminal.pane.TerminalContextMenu.8c17d6786d', 'Close Pane')
  return {
    onSplitRight: () =>
      runNativeChatSplitTarget({ kind: 'workspace-tab', unifiedTabId: tabId, groupId }, 'right'),
    onSplitDown: () =>
      runNativeChatSplitTarget({ kind: 'workspace-tab', unifiedTabId: tabId, groupId }, 'down'),
    canClosePane: canCloseChatPane(groupCount, hasTab ? { isPinned } : undefined, lockedHome),
    closeLabel,
    onClosePane: () => closeItem(tabId)
  }
}
