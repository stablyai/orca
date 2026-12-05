import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../store/index'
import {
  useLiveRuntimePaneTitles,
  useLiveTabLabel,
  useLiveTerminalTabTitle
} from '../../../store/keyed-subscriptions/use-keyed-store-hooks'
import { getCachedTerminalTabForWorktree } from './tab-state/terminal-tab-lookup'
import { useTerminalTabAgentTypes } from '../titles/use-terminal-tab-agent-types'
import '../layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { EMPTY_LAYOUT } from '../layout/empty-terminal-layout'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization'
import { selectUnifiedTerminalTabFields } from './tab-state/terminal-unified-tab-lookup'
import type { TerminalPaneTitleController } from '../titles/use-terminal-pane-title-state'

export function useTerminalPaneTabState({
  tabId,
  worktreeId
}: Pick<TerminalPaneTitleController, 'tabId' | 'worktreeId'>) {
  // Bundle unified-tab reads to reduce lookups and subscriptions per mounted tab.
  const {
    unifiedTabId,
    isChatViewMode,
    unifiedTabLabel: baselineUnifiedTabLabel,
    isTabPinned
  } = useAppStore(
    useShallow((store) =>
      selectUnifiedTerminalTabFields(store.unifiedTabsByWorktree, worktreeId, tabId)
    )
  )
  const unifiedTabLabel = useLiveTabLabel(unifiedTabId, baselineUnifiedTabLabel ?? '') || undefined
  const effectiveChatViewMode = isChatViewMode
  const baselineRuntimePaneTitles = useAppStore((store) => store.runtimePaneTitlesByTabId[tabId])
  const runtimePaneTitlesByPaneId = useLiveRuntimePaneTitles(tabId, baselineRuntimePaneTitles)
  const tabAgentTypeByLeaf = useTerminalTabAgentTypes(tabId)
  const savedLayout = useAppStore((store) => store.terminalLayoutsByTabId[tabId] ?? EMPTY_LAYOUT)
  const baselineTerminalTab = useAppStore((store) =>
    getCachedTerminalTabForWorktree(store.tabsByWorktree, worktreeId, tabId)
  )
  const liveTerminalTitle = useLiveTerminalTabTitle(
    baselineTerminalTab ? tabId : null,
    baselineTerminalTab?.title ?? ''
  )
  const terminalTab = useMemo(
    () =>
      baselineTerminalTab && liveTerminalTitle !== baselineTerminalTab.title
        ? { ...baselineTerminalTab, title: liveTerminalTitle }
        : baselineTerminalTab,
    [baselineTerminalTab, liveTerminalTitle]
  )
  const restoredLayout = useMemo(
    () => (terminalTab ? sanitizeTerminalLayoutPaneTitles(savedLayout, terminalTab) : savedLayout),
    [savedLayout, terminalTab]
  )
  const expectedLayoutLeafIds = useMemo(
    () => collectLayoutLeafIdsInOrder(restoredLayout.root),
    [restoredLayout.root]
  )
  return {
    unifiedTabId,
    isChatViewMode,
    unifiedTabLabel,
    isTabPinned,
    effectiveChatViewMode,
    runtimePaneTitlesByPaneId,
    tabAgentTypeByLeaf,
    savedLayout,
    terminalTab,
    restoredLayout,
    expectedLayoutLeafIds
  }
}
