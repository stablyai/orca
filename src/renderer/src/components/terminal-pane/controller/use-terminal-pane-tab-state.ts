import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useTerminalPaneTitleAgents } from '../titles/use-terminal-pane-title-agents'
import { getCachedTerminalTabForWorktree } from './tab-state/terminal-tab-lookup'
import { useTerminalTabAgentTypes } from '../titles/use-terminal-tab-agent-types'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { EMPTY_LAYOUT } from '../layout/empty-terminal-layout'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization'
import { selectUnifiedTerminalTabFields } from './tab-state/terminal-unified-tab-lookup'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneTabState({
  tabSurface,
  titles
}: Pick<TerminalPaneGroups, 'tabSurface' | 'titles'>) {
  const { tabId, worktreeId } = tabSurface
  const { paneTitles } = titles
  // Bundle unified-tab reads to reduce lookups and subscriptions per mounted tab.
  const {
    unifiedTabId,
    isChatViewMode,
    unifiedTabLabel: baselineUnifiedTabLabel,
    isTabPinned
  } = useAppStoreFields(
    ['unifiedTabsByWorktree'],
    useShallow((store) =>
      selectUnifiedTerminalTabFields(store.unifiedTabsByWorktree, worktreeId, tabId)
    )
  )
  const effectiveChatViewMode = isChatViewMode
  const baselineRuntimePaneTitles = useAppStoreEntry('runtimePaneTitlesByTabId', tabId)
  const tabAgentTypeByLeaf = useTerminalTabAgentTypes(tabId)
  const savedLayout = useAppStoreEntry(
    'terminalLayoutsByTabId',
    tabId,
    (value) => value ?? EMPTY_LAYOUT
  )
  const baselineTerminalTab = useAppStoreKey('tabsByWorktree', (tabsByWorktree) =>
    getCachedTerminalTabForWorktree(tabsByWorktree, worktreeId, tabId)
  )
  const { paneAgents, tabAgent, pruningTitle } = useTerminalPaneTitleAgents({
    tabId,
    unifiedTabId,
    label: baselineUnifiedTabLabel,
    terminalTitle: baselineTerminalTab?.title,
    runtimeTitles: baselineRuntimePaneTitles,
    hasPaneTitles: !!savedLayout.titlesByLeafId || Object.keys(paneTitles).length > 0
  })
  const terminalTab = useMemo(
    () =>
      baselineTerminalTab &&
      pruningTitle !== undefined &&
      pruningTitle !== baselineTerminalTab.title
        ? { ...baselineTerminalTab, title: pruningTitle }
        : baselineTerminalTab,
    [baselineTerminalTab, pruningTitle]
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
    tabAgent,
    isTabPinned,
    effectiveChatViewMode,
    paneAgents,
    tabAgentTypeByLeaf,
    savedLayout,
    terminalTab,
    restoredLayout,
    expectedLayoutLeafIds
  }
}
