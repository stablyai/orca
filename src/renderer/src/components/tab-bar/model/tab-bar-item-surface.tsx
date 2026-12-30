import React from 'react'
import type { ChatTabBotLookup } from '@/lib/workspace/tabs/order/bot-home-tab-order'
import { canToggleNativeChat } from '../../../../../shared/native-chat/native-chat-availability'
import type { PlainShellDisambiguatedLabel } from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { resolveNativeChatTabAgentEvidence } from '../session-actions/native-chat-tab-agent-evidence'
import type { DropIndicator } from '../strip/drop-indicator'
import type { BotTabHideControl } from './bot-hidden-tabs'
import { resolveEditorTabGitStatus, type TabBarItem } from './tab-bar-item-model'
import type { TabBarProps } from '../tab-bar-props'
import type { TabBarRuntimeModel } from './use-tab-bar-runtime-model'
import type { TabBarItemActions } from './use-tab-bar-item-actions'
import TabBarItemRow from './TabBarItemRow'
import { computeTabStripGapWidthPx, type TabStripSegment } from '../strip/tab-strip-window'

export type TabBarItemSurfaceProps = Pick<
  TabBarProps,
  | 'worktreeId'
  | 'activeTabId'
  | 'activeFileId'
  | 'activeBrowserTabId'
  | 'activeSimulatorTabId'
  | 'activeTabType'
  | 'expandedPaneByTabId'
  | 'onCloseSplitPane'
>

export type TabBarItemSurfaceRuntime = Pick<
  TabBarRuntimeModel,
  | 'resolvedGroupId'
  | 'generatedTabTitlesEnabled'
  | 'unifiedTabByVisibleId'
  | 'tabAgentTypesByTabId'
  | 'nativeChatTabWideFallbackUnsafeTabsById'
  | 'nativeChatTranscriptIsLocalReadable'
  | 'managedBrowserCreationEnabled'
  | 'statusByRelativePath'
>

export function renderTabBarItems({
  items,
  homeBotFor,
  legacyOwner,
  props,
  runtime,
  actions,
  dropIndicatorByVisibleId,
  disambiguatedTerminalTitles,
  activeClientHostedBrowserRowId,
  hideControlByItemId,
  onHideBotChatTab,
  segments,
  itemOffset = 0
}: {
  items: TabBarItem[]
  homeBotFor: ChatTabBotLookup | null
  legacyOwner: string | null
  /** Mounted runs of `items` from `itemOffset` on; gaps render as fixed-width spacers. */
  segments: readonly TabStripSegment[]
  /** Items before the strip, such as a pinned Home: segment indices start after them. */
  itemOffset?: number
  props: TabBarItemSurfaceProps
  runtime: TabBarItemSurfaceRuntime
  actions: TabBarItemActions
  dropIndicatorByVisibleId: Map<string, DropIndicator>
  disambiguatedTerminalTitles?: ReadonlyMap<string, PlainShellDisambiguatedLabel>
  activeClientHostedBrowserRowId: string | null
  hideControlByItemId?: ReadonlyMap<string, BotTabHideControl>
  onHideBotChatTab?: (itemId: string) => void
}): React.ReactNode[] {
  const {
    worktreeId,
    activeTabId,
    activeFileId,
    activeBrowserTabId,
    activeSimulatorTabId,
    activeTabType,
    expandedPaneByTabId
  } = props
  const {
    resolvedGroupId,
    generatedTabTitlesEnabled,
    unifiedTabByVisibleId,
    tabAgentTypesByTabId,
    nativeChatTabWideFallbackUnsafeTabsById,
    nativeChatTranscriptIsLocalReadable,
    managedBrowserCreationEnabled,
    statusByRelativePath
  } = runtime

  // Client-hosted selection leaves group activeTabId intact; suppress the covered tab’s underline to avoid two active slots.
  const clientHostedRowOwnsActiveState = activeClientHostedBrowserRowId !== null

  function isActiveItem(item: TabBarItem): boolean {
    if (clientHostedRowOwnsActiveState) {
      return false
    }
    if (item.type === 'terminal') {
      return (
        (activeTabType === 'terminal' || activeTabType === 'simulator') && item.id === activeTabId
      )
    }
    if (item.type === 'browser') {
      return activeTabType === 'browser' && activeBrowserTabId === item.id
    }
    if (item.type === 'simulator') {
      return activeTabType === 'simulator' && item.id === activeSimulatorTabId
    }
    if (item.type === 'agent-session' || item.type === 'room') {
      return activeTabType === 'agent-session' && item.id === activeTabId
    }
    return (activeTabType === 'editor' || activeTabType === 'simulator') && activeFileId === item.id
  }

  const unpinnedCount = items.filter((item) => !item.isPinned).length

  function renderRow(item: TabBarItem, index: number): React.ReactNode {
    // "Close others" enables at tabCount > 1: count what it closes, pinned never.
    const closableOthers = unpinnedCount - (item.isPinned ? 0 : 1)
    let canToggleViewMode = false
    let isChatView = false
    let viewModeTabId: string | undefined
    if (item.type === 'terminal') {
      const unifiedTabForItem = unifiedTabByVisibleId.get(item.id)
      // Carry the agent *identity* (not just "an agent exists") so the native-chat gate can reject agents like Grok.
      const resolvedAgent = resolveNativeChatTabAgentEvidence(item.data, unifiedTabForItem)
      // Key the live-agent lookup by the backing terminal tab id: agent-status pane keys use it, not the unified tab id.
      const detectedAgent = tabAgentTypesByTabId[item.data.id] ?? null
      const tabWideFallbackSafe = nativeChatTabWideFallbackUnsafeTabsById[item.data.id] !== true
      canToggleViewMode =
        unifiedTabForItem !== undefined &&
        canToggleNativeChat({
          contentType: 'terminal',
          launchAgent: tabWideFallbackSafe ? item.data.launchAgent : null,
          detectedAgent,
          resolvedAgent: tabWideFallbackSafe ? resolvedAgent : null,
          nativeChatTranscriptIsLocalReadable,
          isChatViewMode: unifiedTabForItem.viewMode === 'chat'
        })
      isChatView = unifiedTabForItem?.viewMode === 'chat'
      viewModeTabId = unifiedTabForItem?.id
    }
    const terminalDisambiguation =
      item.type === 'terminal' ? disambiguatedTerminalTitles?.get(item.id) : undefined
    const hideControl =
      item.type === 'agent-session' ? hideControlByItemId?.get(item.id) : undefined
    return (
      <TabBarItemRow
        key={item.id}
        item={item}
        hideBotChat={hideControl && onHideBotChatTab ? () => onHideBotChatTab(item.id) : undefined}
        hideBotChatBlockedReason={hideControl?.blockedReason ?? null}
        legacyOwner={
          item.type === 'agent-session' &&
          item.data.executionHostId == null &&
          item.data.worktreeId === worktreeId
            ? legacyOwner
            : undefined
        }
        bot={
          item.type === 'agent-session' ? (homeBotFor?.(item.data.executionHostId) ?? null) : null
        }
        actions={actions}
        worktreeId={worktreeId}
        groupId={resolvedGroupId}
        generatedTabTitlesEnabled={generatedTabTitlesEnabled}
        tabCount={closableOthers + 1}
        hasTabsToLeft={index > 0}
        hasTabsToRight={index < items.length - 1}
        isActive={isActiveItem(item)}
        isExpanded={item.type === 'terminal' && expandedPaneByTabId[item.id] === true}
        displayTitleOverride={terminalDisambiguation?.label}
        displayTitleBase={terminalDisambiguation?.baseTitle}
        dropIndicator={dropIndicatorByVisibleId.get(item.id) ?? null}
        canToggleViewMode={canToggleViewMode}
        isChatView={isChatView}
        viewModeTabId={viewModeTabId}
        canDuplicate={item.type === 'browser' && managedBrowserCreationEnabled}
        canCloseSplitPane={props.onCloseSplitPane !== undefined}
        gitStatus={
          item.type === 'editor' ? resolveEditorTabGitStatus(item.data, statusByRelativePath) : null
        }
      />
    )
  }

  const rows: React.ReactNode[] = []
  for (const segment of segments) {
    if (segment.kind === 'gap') {
      rows.push(
        <div
          key={`tab-strip-gap-${segment.start}`}
          aria-hidden
          data-tab-strip-gap=""
          data-tab-strip-gap-start={segment.start}
          data-tab-strip-gap-end={segment.end}
          className="flex-none"
          style={{ width: computeTabStripGapWidthPx(segment.end - segment.start) }}
        />
      )
      continue
    }
    for (let index = segment.start + itemOffset; index < segment.end + itemOffset; index++) {
      rows.push(renderRow(items[index], index))
    }
  }
  return rows
}
