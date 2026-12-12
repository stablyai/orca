import React from 'react'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import {
  botGroupMemberBots,
  type BotSidebarEntry as BotSidebarListEntry
} from '../../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { CustomBotGroupsConfig } from '../../../../../shared/bots/custom-bot-groups'
import { BotGroupRow } from '../BotGroupRow'
import { BotSidebarDragFrame, BotSidebarEntry, type BotSidebarEntryDrag } from '../BotSidebarEntry'
import { BotSidebarVirtualRows } from '../BotSidebarVirtualRows'
import { BotCustomGroupedList } from './BotCustomGroupedList'

type SidebarEntry = BotSidebarListEntry<Bot, BotGroup, FolderWorkspace>

type SidebarDragController = {
  state: {
    draggingGroupId: string | null
    previewOffsetsById?: ReadonlyMap<string, number> | null
    dropIndicatorY: number | null
  }
  onHandlePointerDown: (event: React.PointerEvent<HTMLElement>, id: string) => void
}

export function BotSidebarEntriesBody({
  entries,
  virtualEntries,
  bots,
  activeGroupId,
  activeWorkspaceId,
  pendingRenameKey,
  revealId,
  draggable,
  drag,
  groupedViewMode,
  config,
  localCollapsedKeys,
  onToggleSection,
  onOpenGroupEditor,
  onOpenBot,
  onEditNativeGroup,
  onDeleteNativeGroup,
  onPendingRenameConsumed
}: {
  entries: readonly SidebarEntry[]
  virtualEntries: readonly SidebarEntry[]
  bots: readonly Bot[]
  activeGroupId: string | null | undefined
  activeWorkspaceId: string | null
  pendingRenameKey: string | null
  revealId: string | undefined
  draggable: boolean
  drag: SidebarDragController
  groupedViewMode: 'departments' | 'projects' | null
  config: CustomBotGroupsConfig
  localCollapsedKeys: ReadonlySet<string>
  onToggleSection: (sectionKey: string, groupId?: string) => void
  onOpenGroupEditor: (focus?: { tab: 'departments' | 'projects'; groupId?: string }) => void
  onOpenBot: () => void
  onEditNativeGroup: (group: BotGroup) => void
  onDeleteNativeGroup: (group: BotGroup) => void
  onPendingRenameConsumed: (entryId: string) => void
}): React.JSX.Element {
  const renderEntryRow = (
    entry: SidebarEntry,
    entryDrag?: BotSidebarEntryDrag
  ): React.JSX.Element =>
    entry.kind === 'group' ? (
      <BotSidebarDragFrame id={entry.id} drag={entryDrag}>
        <BotGroupRow
          group={entry.group}
          home={entry.home}
          members={botGroupMemberBots(entry.group, bots)}
          isActive={activeGroupId === entry.group.id}
          onOpen={onOpenBot}
          onManageMembers={() => onEditNativeGroup(entry.group)}
          onDelete={() => onDeleteNativeGroup(entry.group)}
          dragHandle={Boolean(entryDrag)}
        />
      </BotSidebarDragFrame>
    ) : (
      <BotSidebarEntry
        bot={entry.bot}
        home={entry.home}
        isActive={activeWorkspaceId === folderWorkspaceKey(entry.home.id)}
        onOpen={onOpenBot}
        drag={entryDrag}
        beginRename={pendingRenameKey === entry.id}
        onBeginRenameConsumed={() => onPendingRenameConsumed(entry.id)}
      />
    )

  if (groupedViewMode) {
    return (
      <BotCustomGroupedList
        entries={entries}
        config={config}
        viewMode={groupedViewMode}
        localCollapsedKeys={localCollapsedKeys}
        onToggleSection={onToggleSection}
        onOpenManager={onOpenGroupEditor}
        renderEntry={(entry) => renderEntryRow(entry)}
      />
    )
  }

  return (
    <>
      <BotSidebarVirtualRows
        entries={virtualEntries}
        draggingId={drag.state.draggingGroupId}
        revealId={revealId}
        renderEntry={(entry, index) => {
          const entryDrag: BotSidebarEntryDrag | undefined = draggable
            ? {
                index,
                dragging: drag.state.draggingGroupId === entry.id,
                settling: drag.state.draggingGroupId !== null,
                offset: drag.state.previewOffsetsById?.get(entry.id) ?? 0,
                onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
              }
            : undefined
          return renderEntryRow(entry, entryDrag)
        }}
      />
      {drag.state.draggingGroupId !== null && drag.state.dropIndicatorY !== null ? (
        <WorktreeSidebarDropIndicator y={drag.state.dropIndicatorY} />
      ) : null}
    </>
  )
}
