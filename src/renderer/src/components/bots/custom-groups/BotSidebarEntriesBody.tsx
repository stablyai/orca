import React from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import {
  botGroupMemberBots,
  type BotSidebarEntry as BotSidebarListEntry
} from '../../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { CustomBotGroupsConfig } from '../../../../../shared/bots/custom-bot-groups'
import { BotGroupRow } from '../BotGroupRow'
import { BotSidebarDragFrame, BotSidebarEntry, type BotSidebarEntryDrag } from '../BotSidebarEntry'
import { BotSidebarVirtualRows } from '../BotSidebarVirtualRows'
import type { useBotSidebarReorder } from '../use-bot-sidebar-reorder'
import type { useBotSidebarSelection } from '../use-bot-sidebar-selection'
import { BotCustomGroupedList } from './BotCustomGroupedList'

type SidebarEntry = BotSidebarListEntry<Bot, BotGroup, FolderWorkspace>

export function BotSidebarEntriesBody({
  entries,
  virtualEntries,
  bots,
  allBots,
  tabScoped,
  activeGroupId,
  keyboardPreviewActive,
  previewId,
  isActiveHome,
  pendingRenameKey,
  revealId,
  draggable,
  windowDrag,
  drag,
  singleBotExpanded,
  onShortcutWorkersChange,
  selectionForEntry,
  groupedViewMode,
  customGroups,
  onOpenBot,
  onEditNativeGroup,
  onDeleteNativeGroup,
  onPendingRenameConsumed
}: {
  entries: readonly SidebarEntry[]
  virtualEntries: readonly SidebarEntry[]
  bots: readonly Bot[]
  allBots: readonly Bot[]
  tabScoped: boolean
  activeGroupId: string | null | undefined
  keyboardPreviewActive: boolean
  previewId: string | undefined
  isActiveHome: (bot: Bot, homeId: string) => boolean
  pendingRenameKey: string | null
  revealId: string | undefined
  draggable: boolean
  windowDrag: boolean
  drag: ReturnType<typeof useBotSidebarReorder>
  singleBotExpanded: boolean
  onShortcutWorkersChange: React.ComponentProps<typeof BotSidebarEntry>['onShortcutWorkersChange']
  selectionForEntry: ReturnType<typeof useBotSidebarSelection>
  groupedViewMode: 'departments' | 'projects' | null
  customGroups: {
    config: CustomBotGroupsConfig
    localCollapsedKeys: ReadonlySet<string>
    toggleSectionCollapsed: (sectionKey: string, groupId?: string) => void
    openGroupEditor: (focus?: { tab: 'departments' | 'projects'; groupId?: string }) => void
  }
  onOpenBot: () => void
  onEditNativeGroup: (group: BotGroup) => void
  onDeleteNativeGroup: (group: BotGroup) => void
  onPendingRenameConsumed: (entryId: string) => void
}): React.JSX.Element {
  const renderEntryRow = (
    entry: SidebarEntry,
    entryDrag?: BotSidebarEntryDrag
  ): React.JSX.Element => {
    const entrySelection = selectionForEntry(entry)
    const rename = {
      beginRename: pendingRenameKey === entry.id,
      onBeginRenameConsumed: () => onPendingRenameConsumed(entry.id)
    }
    return entry.kind === 'group' ? (
      <BotSidebarDragFrame id={entry.id} drag={entryDrag}>
        <BotGroupRow
          group={entry.group}
          home={entry.home}
          members={botGroupMemberBots(entry.group, tabScoped ? allBots : bots)}
          isActive={!keyboardPreviewActive && activeGroupId === entry.group.id}
          onOpen={onOpenBot}
          onManageMembers={() => onEditNativeGroup(entry.group)}
          onDelete={() => onDeleteNativeGroup(entry.group)}
          dragHandle={Boolean(entryDrag && draggable)}
          {...rename}
          selection={entrySelection}
        />
      </BotSidebarDragFrame>
    ) : (
      <BotSidebarEntry
        bot={entry.bot}
        home={entry.home}
        isActive={isActiveHome(entry.bot, entry.home.id)}
        onOpen={onOpenBot}
        drag={entryDrag}
        alwaysExpanded={singleBotExpanded}
        ignoreSleepingWorkers={tabScoped}
        onShortcutWorkersChange={onShortcutWorkersChange}
        {...rename}
        selection={entrySelection}
      />
    )
  }

  if (groupedViewMode) {
    return (
      <BotCustomGroupedList
        entries={entries}
        config={customGroups.config}
        viewMode={groupedViewMode}
        localCollapsedKeys={customGroups.localCollapsedKeys}
        onToggleSection={customGroups.toggleSectionCollapsed}
        onOpenManager={customGroups.openGroupEditor}
        renderEntry={(entry) => renderEntryRow(entry)}
      />
    )
  }

  return (
    <>
      {virtualEntries.length > 0 ? (
        <BotSidebarVirtualRows
          entries={virtualEntries}
          draggingId={drag.state.draggingGroupId}
          revealId={revealId}
          previewId={previewId}
          renderEntry={(entry, index) => {
            const entryDrag: BotSidebarEntryDrag | undefined =
              draggable || (windowDrag && entry.kind === 'bot')
                ? {
                    index,
                    dragging: drag.state.draggingGroupId === entry.id,
                    settling: drag.state.draggingGroupId !== null,
                    offset: drag.offsets?.get(entry.id) ?? 0,
                    onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                  }
                : undefined
            return renderEntryRow(entry, entryDrag)
          }}
        />
      ) : null}
      {drag.state.draggingGroupId !== null && drag.state.dropIndicatorY !== null ? (
        <WorktreeSidebarDropIndicator y={drag.state.dropIndicatorY} />
      ) : null}
    </>
  )
}
