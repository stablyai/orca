import type { PaneEndActions } from '@/components/pane-header/PaneExpandAndClose'
import { useWorkspacePaneExpansion } from '@/components/tab-group/expanded-tab-group'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { getCachedTerminalGroupIdForWorktree } from './tab-state/terminal-unified-tab-lookup'
import { useTranslate } from '@/i18n/use-translate'
import {
  canCloseTerminalPane,
  terminalPaneCloseLabel
} from '../layout/close/terminal-pane-close-affordance'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneEndActions({
  tabSurface,
  paneHost,
  savedTab,
  expansion,
  paneMenu
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'savedTab' | 'expansion' | 'paneMenu'>) {
  const t = useTranslate()
  const { isVisible, showSplitButton, tabId, worktreeId, isolatedPaneKey } = tabSurface
  const { paneCount } = paneHost
  const { contextMenu } = paneMenu
  const workspaceExpansion = useWorkspacePaneExpansion(
    worktreeId,
    paneCount === 1 && isVisible && showSplitButton && !isolatedPaneKey ? tabId : undefined
  )
  const closesGroup = useAppStoreFieldsWhen(
    Boolean(workspaceExpansion),
    ['groupsByWorktree', 'unifiedTabsByWorktree'],
    (state) => {
      const groupId = getCachedTerminalGroupIdForWorktree(
        state.unifiedTabsByWorktree,
        worktreeId,
        tabId
      )
      return state.groupsByWorktree[worktreeId]?.some(
        (group) => group.id === groupId && group.tabOrder.length === 1
      )
    },
    false
  )
  const canClose = canCloseTerminalPane({
    paneCount,
    showSplitButton,
    isTabPinned: savedTab.isTabPinned
  })
  return (paneId: number): PaneEndActions => ({
    expansion:
      paneCount > 1
        ? {
            expanded: expansion.expandedPaneId === paneId,
            toggle: () => contextMenu.runForPane(paneId, contextMenu.onToggleExpand)
          }
        : workspaceExpansion,
    close: canClose
      ? {
          label: terminalPaneCloseLabel(paneCount, t, closesGroup),
          binding: 'terminal.closePane',
          run: () => contextMenu.runForPane(paneId, contextMenu.onClosePane)
        }
      : undefined
  })
}
