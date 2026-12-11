import { useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../store/index'
import { useAppViewExternalStore } from '../../../store/retained-views/app-state-view'
import { getAppLiveTabTitleStore } from '../../../store/keyed-subscriptions/live-tab-title-store'
import { getCachedTerminalTabForWorktree } from './tab-state/terminal-tab-lookup'
import { useTerminalTabAgentTypes } from '../titles/use-terminal-tab-agent-types'
import '../layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { EMPTY_LAYOUT } from '../layout/empty-terminal-layout'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization'
import { resolveExplicitTerminalTitleAgentType } from '../../../../../shared/agent-status/title/terminal-title-agent-type'
import { selectUnifiedTerminalTabFields } from './tab-state/terminal-unified-tab-lookup'
import type { TerminalPaneTitleController } from '../titles/use-terminal-pane-title-state'

const EMPTY_PANE_TITLES: Record<number, string> = Object.freeze({})

function computeCommittedTitleAgentKey(
  paneTitles: Readonly<Record<number, string>> | undefined,
  tabLabel: string | undefined,
  terminalTitle: string | undefined
): string {
  let paneKey = ''
  if (paneTitles) {
    for (const paneId of Object.keys(paneTitles)) {
      const agent = resolveExplicitTerminalTitleAgentType(paneTitles[Number(paneId)] ?? '')
      if (agent) {
        paneKey += `${paneId}:${agent},`
      }
    }
  }
  const labelAgent = resolveExplicitTerminalTitleAgentType(tabLabel ?? '') ?? ''
  const titleAgent = resolveExplicitTerminalTitleAgentType(terminalTitle ?? '') ?? ''
  return `${paneKey}|${labelAgent}|${titleAgent}`
}

/** Subscribes only to committed agent types derived from live titles so OSC spinner ticks do not re-render TerminalPane. */
function useLiveCommittedTitleAgentKey({
  tabId,
  unifiedTabId,
  baselineRuntimePaneTitles,
  baselineUnifiedTabLabel,
  baselineTerminalTitle
}: {
  tabId: string
  unifiedTabId: string | null | undefined
  baselineRuntimePaneTitles: Record<number, string> | undefined
  baselineUnifiedTabLabel: string | undefined
  baselineTerminalTitle: string | undefined
}): string {
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!store) {
        return () => {}
      }
      const unsubPane = store.paneTitles.subscribeKey(tabId, listener)
      const unsubTerminal = store.terminalTitles.subscribeKey(tabId, listener)
      const unsubLabel = unifiedTabId ? store.tabLabels.subscribeKey(unifiedTabId, listener) : null
      return () => {
        unsubPane()
        unsubTerminal()
        unsubLabel?.()
      }
    },
    [store, tabId, unifiedTabId]
  )
  return useAppViewExternalStore(
    subscribe,
    () =>
      computeCommittedTitleAgentKey(
        store?.paneTitles.get(tabId) ?? baselineRuntimePaneTitles,
        (unifiedTabId ? store?.tabLabels.get(unifiedTabId) : undefined) ?? baselineUnifiedTabLabel,
        store?.terminalTitles.get(tabId) ?? baselineTerminalTitle
      ),
    () =>
      computeCommittedTitleAgentKey(
        baselineRuntimePaneTitles,
        baselineUnifiedTabLabel,
        baselineTerminalTitle
      )
  )
}

export function readLiveTitlesForTerminalTab(
  tabId: string,
  unifiedTabId: string | null | undefined,
  baselineRuntimePaneTitles: Record<number, string> | undefined,
  baselineUnifiedTabLabel: string | undefined,
  baselineTerminalTitle: string | undefined
): {
  runtimePaneTitlesByPaneId: Record<number, string>
  unifiedTabLabel: string | undefined
  terminalTitle: string | undefined
} {
  const store = getAppLiveTabTitleStore()
  const runtimePaneTitlesByPaneId =
    store?.paneTitles.get(tabId) ?? baselineRuntimePaneTitles ?? EMPTY_PANE_TITLES
  const unifiedTabLabel =
    ((unifiedTabId ? store?.tabLabels.get(unifiedTabId) : undefined) ??
      baselineUnifiedTabLabel ??
      '') ||
    undefined
  const terminalTitle = store?.terminalTitles.get(tabId) ?? baselineTerminalTitle
  return { runtimePaneTitlesByPaneId, unifiedTabLabel, terminalTitle }
}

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
  const effectiveChatViewMode = isChatViewMode
  const baselineRuntimePaneTitles = useAppStore((store) => store.runtimePaneTitlesByTabId[tabId])
  const tabAgentTypeByLeaf = useTerminalTabAgentTypes(tabId)
  const savedLayout = useAppStore((store) => store.terminalLayoutsByTabId[tabId] ?? EMPTY_LAYOUT)
  const terminalTab = useAppStore((store) =>
    getCachedTerminalTabForWorktree(store.tabsByWorktree, worktreeId, tabId)
  )
  const liveTitleAgentKey = useLiveCommittedTitleAgentKey({
    tabId,
    unifiedTabId,
    baselineRuntimePaneTitles,
    baselineUnifiedTabLabel,
    baselineTerminalTitle: terminalTab?.title
  })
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
    baselineUnifiedTabLabel,
    isTabPinned,
    effectiveChatViewMode,
    baselineRuntimePaneTitles,
    liveTitleAgentKey,
    tabAgentTypeByLeaf,
    savedLayout,
    terminalTab,
    restoredLayout,
    expectedLayoutLeafIds
  }
}
