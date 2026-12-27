import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useMemo, useState } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  disambiguatePlainShellTabTitles,
  type PlainShellDisambiguatedLabel
} from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { TabBarProps } from '../tab-bar-props'
import {
  buildOrderedTabItems,
  buildTabDropIndicators,
  findActiveVisibleTabId,
  type TabBarItem
} from './tab-bar-item-model'
import { buildTabStripLayoutKey, resolveRoomTabNames, sameStringMap } from './tab-bar-item-label'
import type { DropIndicator } from '../strip/drop-indicator'
import type { HoveredTabInsertion } from '../../tab-group/drag/tab-insertion'
import { sameStringArray } from '@/runtime/web-session-tabs-sync/snapshots/state-equality-core'
import { useBotGroups } from '@/lib/bot-group-list'

const EMPTY_TERMINAL_TABS: readonly TerminalTab[] = []

export type TabBarItemProjection = {
  orderedItems: TabBarItem[]
  sortableIds: string[]
  dropIndicatorByVisibleId: Map<string, DropIndicator>
  disambiguatedTerminalTitles: Map<string, PlainShellDisambiguatedLabel>
  hoveredInsertion: HoveredTabInsertion | null
  activeVisibleTabId: string | null
  /** The active item's unified tab id; resolved here so strip re-renders don't search every tab. */
  activeUnifiedTabId: string | null
  tabStripLayoutKey: string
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
  const orderedIds = useMemo(() => orderedItems.map((item) => item.id), [orderedItems])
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
    () => buildTabDropIndicators(orderedItems, activeIndicator),
    [activeIndicator, orderedItems]
  )
  const activeVisibleTabId = useMemo(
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
  const activeUnifiedTabId = useMemo(
    () => orderedItems.find((item) => item.id === activeVisibleTabId)?.unifiedTabId ?? null,
    [activeVisibleTabId, orderedItems]
  )
  // Collide across the whole worktree (matching getNextTerminalOrdinal and mobile projections) so labels stay stable across groups.
  const worktreeTerminalTabs = useAppStoreEntry(
    'tabsByWorktree',
    props.worktreeId,
    (value) => value ?? EMPTY_TERMINAL_TABS
  )
  const disambiguatedTerminalTitles = useMemo(
    () =>
      disambiguatePlainShellTabTitles(
        worktreeTerminalTabs.length > 0
          ? worktreeTerminalTabs
          : orderedItems.flatMap((item) => (item.type === 'terminal' ? [item.data] : [])),
        generatedTabTitlesEnabled
      ),
    [worktreeTerminalTabs, orderedItems, generatedTabTitlesEnabled]
  )
  const chatNames = useStructuredChatTabNames()
  const botGroups = useBotGroups(roomTabIds.length > 0)
  const resolvedRoomNames = useMemo(
    () =>
      roomTabIds.length === 0 || botGroups.length === 0
        ? undefined
        : resolveRoomTabNames(orderedItems, botGroups),
    [roomTabIds.length, botGroups, orderedItems]
  )
  const [roomNames, setRoomNames] = useState(resolvedRoomNames)
  const [comparedRoomNames, setComparedRoomNames] = useState(resolvedRoomNames)
  if (comparedRoomNames !== resolvedRoomNames) {
    setComparedRoomNames(resolvedRoomNames)
    if (!sameStringMap(roomNames, resolvedRoomNames)) {
      setRoomNames(resolvedRoomNames)
    }
  }
  const tabStripLayoutKey = useMemo(
    () =>
      buildTabStripLayoutKey(
        orderedItems,
        generatedTabTitlesEnabled,
        expandedPaneByTabId,
        statusByRelativePath,
        chatNames,
        undefined,
        disambiguatedTerminalTitles,
        roomNames
      ),
    [
      expandedPaneByTabId,
      generatedTabTitlesEnabled,
      orderedItems,
      statusByRelativePath,
      chatNames,
      disambiguatedTerminalTitles,
      roomNames
    ]
  )

  return {
    orderedItems,
    sortableIds,
    dropIndicatorByVisibleId,
    disambiguatedTerminalTitles,
    hoveredInsertion: activeIndicator,
    activeVisibleTabId,
    activeUnifiedTabId,
    tabStripLayoutKey
  }
}
