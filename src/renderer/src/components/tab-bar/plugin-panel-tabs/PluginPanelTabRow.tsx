import React, { memo } from 'react'
import { shallow } from 'zustand/shallow'
import {
  setPluginPanelTabColor,
  setPluginPanelTabTitle
} from '@/lib/plugins/panels/plugin-panel-tab-appearance'
import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'
import type { TabBarItem } from '../model/tab-bar-item-model'
import type { TabBarItemActions } from '../model/use-tab-bar-item-actions'
import type { DropIndicator } from '../strip/drop-indicator'
import SortableTab from '../terminal-tabs/SortableTab'
import { PluginPanelGlyph } from './PluginPanelGlyph'

// Why only values and `actions`: anything a tab draws must be a compared prop, as in TabBarItemRow.
type PluginPanelTabRowProps = {
  item: Extract<TabBarItem, { type: 'plugin-panel' }>
  actions: TabBarItemActions
  worktreeId: string
  groupId: string
  tabCount: number
  hasTabsToLeft: boolean
  hasTabsToRight: boolean
  isActive: boolean
  dropIndicator: DropIndicator
  canCloseSplitPane: boolean
}

/** A plugin panel's tab in the strip: the panel's title and icon, on the shared sortable tab. */
function PluginPanelTabRow({
  item,
  actions,
  worktreeId,
  groupId,
  tabCount,
  hasTabsToLeft,
  hasTabsToRight,
  isActive,
  dropIndicator,
  canCloseSplitPane
}: PluginPanelTabRowProps): React.JSX.Element {
  // The live panel wins over the saved label, so a plugin update that retitles it shows at once.
  const panel = usePluginPanels().find((entry) => entry.tabKey === item.data.entityId)
  const title = panel?.title ?? item.data.label
  const dragData: TabDragItemData = {
    kind: 'tab',
    worktreeId,
    groupId,
    unifiedTabId: item.unifiedTabId,
    visibleTabId: item.id,
    tabType: item.type,
    label: item.data.customLabel ?? title,
    color: null
  }
  return (
    <SortableTab
      tab={{
        id: item.id,
        worktreeId,
        title,
        customTitle: item.data.customLabel,
        color: item.data.color
      }}
      agent={null}
      unifiedTabId={item.unifiedTabId}
      groupId={groupId}
      tabCount={tabCount}
      hasTabsToRight={hasTabsToRight}
      hasTabsToLeft={hasTabsToLeft}
      isActive={isActive}
      isPinned={item.isPinned}
      isExpanded={false}
      onActivate={actions.activatePluginPanel}
      // Why closeFile: it closes by unified tab id; `close` takes any other tab for a terminal.
      onClose={actions.closeFile}
      onCloseOthers={actions.closeOthers}
      onCloseToRight={actions.closeToRight}
      onCloseToLeft={actions.closeToLeft}
      onCloseSplitPane={canCloseSplitPane ? actions.closeSplitPane : undefined}
      // Why not the strip's own: those look a tab up as a terminal or a chat and find neither here.
      onSetCustomTitle={setPluginPanelTabTitle}
      onSetTabColor={setPluginPanelTabColor}
      onTogglePin={() => actions.togglePinned(item)}
      onToggleExpand={() => {}}
      dragData={dragData}
      dropIndicator={dropIndicator}
      canSplitTerminal={false}
      canContinueInTerminal={false}
      identityIcon={<PluginPanelGlyph panel={panel} className="size-3" />}
      identityDetail={panel?.pluginName}
    />
  )
}

// Why field-by-field: the strip rebuilds every `item` and its `data` on any tab write.
function samePluginPanelTabRowProps(
  previous: PluginPanelTabRowProps,
  next: PluginPanelTabRowProps
): boolean {
  const { item: previousItem, ...previousRest } = previous
  const { item: nextItem, ...nextRest } = next
  const { data: previousData, ...previousIdentity } = previousItem
  const { data: nextData, ...nextIdentity } = nextItem
  return (
    shallow(previousRest, nextRest) &&
    shallow(previousIdentity, nextIdentity) &&
    shallow(previousData, nextData)
  )
}

export default memo(PluginPanelTabRow, samePluginPanelTabRowProps)
