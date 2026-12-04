import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useMemo, useState } from 'react'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabBarProps } from '../tab-bar-props'
import {
  buildOrderedTabItems,
  buildTabDropIndicators,
  buildTabStripLayoutKey,
  findActiveVisibleTabId,
  type TabBarItem
} from './tab-bar-item-model'
import type { DropIndicator } from '../strip/drop-indicator'
import { sameStringArray } from '@/runtime/web-session-tabs-sync/snapshots/state-equality-core'
import { buildTabBarClusterRows, type TabClusterHead } from './tab-bar-cluster-rows'

export type TabBarItemProjection = {
  orderedItems: TabBarItem[]
  sortableIds: string[]
  dropIndicatorByVisibleId: Map<string, DropIndicator>
  activeVisibleTabId: string | null
  /** The active item's unified tab id; resolved here so strip re-renders don't search every tab. */
  activeUnifiedTabId: string | null
  tabStripLayoutKey: string
  clusterHeadByAnchorTabId: Map<string, TabClusterHead>
}

export function useTabBarItemProjection({
  props,
  resolvedGroupId,
  unifiedTabs,
  unifiedTabByVisibleId,
  generatedTabTitlesEnabled,
  statusByRelativePath
}: {
  props: TabBarProps
  resolvedGroupId: string
  unifiedTabs: readonly Tab[]
  unifiedTabByVisibleId: Map<string, Tab>
  generatedTabTitlesEnabled: boolean
  statusByRelativePath: Map<string, GitFileStatus>
}): TabBarItemProjection {
  const {
    tabs,
    editorFiles,
    browserTabs,
    agentSessionTabs,
    tabBarOrder,
    hoveredTabInsertion,
    activeTabId,
    activeFileId,
    activeBrowserTabId,
    activeSimulatorTabId,
    activeTabType,
    expandedPaneByTabId
  } = props
  const terminalMap = useMemo(() => new Map(tabs.map((tab) => [tab.id, tab])), [tabs])
  const editorMap = useMemo(
    () => new Map((editorFiles ?? []).map((file) => [file.tabId ?? file.id, file])),
    [editorFiles]
  )
  const browserMap = useMemo(
    () => new Map((browserTabs ?? []).map((tab) => [tab.id, tab])),
    [browserTabs]
  )
  const agentSessionMap = useMemo(
    () => new Map((agentSessionTabs ?? []).map((tab) => [tab.id, tab])),
    [agentSessionTabs]
  )
  const terminalIds = useMemo(() => tabs.map((tab) => tab.id), [tabs])
  const editorFileIds = useMemo(
    () => editorFiles?.map((file) => file.tabId ?? file.id) ?? [],
    [editorFiles]
  )
  const browserTabIds = useMemo(() => browserTabs?.map((tab) => tab.id) ?? [], [browserTabs])
  const simulatorTabIds = useMemo(
    () =>
      unifiedTabs
        .filter((tab) => tab.groupId === resolvedGroupId && tab.contentType === 'simulator')
        .map((tab) => tab.id),
    [unifiedTabs, resolvedGroupId]
  )
  const roomTabIds = useMemo(
    () =>
      unifiedTabs
        .filter((tab) => tab.groupId === resolvedGroupId && tab.contentType === 'room')
        .map((tab) => tab.id),
    [unifiedTabs, resolvedGroupId]
  )
  const agentSessionTabIds = useMemo(
    () => agentSessionTabs?.map((tab) => tab.id) ?? [],
    [agentSessionTabs]
  )
  const orderedItems = useMemo(
    () =>
      buildOrderedTabItems({
        tabBarOrder,
        terminalIds,
        editorFileIds,
        browserTabIds,
        simulatorTabIds,
        roomTabIds,
        agentSessionTabIds,
        terminalMap,
        editorMap,
        browserMap,
        agentSessionMap,
        unifiedTabByVisibleId
      }),
    [
      tabBarOrder,
      terminalIds,
      editorFileIds,
      browserTabIds,
      simulatorTabIds,
      roomTabIds,
      agentSessionTabIds,
      terminalMap,
      editorMap,
      browserMap,
      agentSessionMap,
      unifiedTabByVisibleId
    ]
  )
  const fullActiveVisibleTabId = useMemo(
    () =>
      findActiveVisibleTabId(orderedItems, {
        activeTabId,
        activeFileId,
        activeBrowserTabId,
        activeSimulatorTabId,
        activeTabType
      }),
    [
      activeBrowserTabId,
      activeFileId,
      activeSimulatorTabId,
      activeTabId,
      activeTabType,
      orderedItems
    ]
  )
  const clusterRows = useMemo(
    () => buildTabBarClusterRows(orderedItems, fullActiveVisibleTabId),
    [fullActiveVisibleTabId, orderedItems]
  )
  const visibleItems = clusterRows.items
  const orderedIds = useMemo(() => visibleItems.map((item) => item.id), [visibleItems])
  // Why: dnd-kit re-renders every tab when this array's identity changes, and the items rebuild on any tab write.
  const [sortableIds, setSortableIds] = useState(orderedIds)
  // Compare once per rebuilt id list: a windowed strip re-renders on scroll without any tab change.
  const [comparedIds, setComparedIds] = useState(orderedIds)
  if (comparedIds !== orderedIds) {
    setComparedIds(orderedIds)
    if (!sameStringArray(sortableIds, orderedIds)) {
      setSortableIds(orderedIds)
    }
  }
  const activeIndicator =
    hoveredTabInsertion?.groupId === resolvedGroupId ? hoveredTabInsertion : null
  const dropIndicatorByVisibleId = useMemo(
    () => buildTabDropIndicators(visibleItems, activeIndicator),
    [activeIndicator, visibleItems]
  )
  const activeVisibleTabId =
    fullActiveVisibleTabId !== null &&
    visibleItems.some((item) => item.id === fullActiveVisibleTabId)
      ? fullActiveVisibleTabId
      : null
  const activeUnifiedTabId = useMemo(
    () => visibleItems.find((item) => item.id === activeVisibleTabId)?.unifiedTabId ?? null,
    [activeVisibleTabId, visibleItems]
  )
  const chatNames = useStructuredChatTabNames()
  const tabStripLayoutKey = useMemo(
    () =>
      buildTabStripLayoutKey(
        visibleItems,
        generatedTabTitlesEnabled,
        expandedPaneByTabId,
        statusByRelativePath,
        chatNames
      ),
    [expandedPaneByTabId, generatedTabTitlesEnabled, visibleItems, statusByRelativePath, chatNames]
  )

  return {
    orderedItems: visibleItems,
    sortableIds,
    dropIndicatorByVisibleId,
    activeVisibleTabId,
    activeUnifiedTabId,
    tabStripLayoutKey,
    clusterHeadByAnchorTabId: clusterRows.headByAnchorTabId
  }
}
