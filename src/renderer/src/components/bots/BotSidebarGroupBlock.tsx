import React from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type {
  BotGroupMemberSignals,
  BotSidebarGroupRow
} from '../../../../shared/bots/bot-sidebar-group-rows'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragFrame, BotSidebarEntry, type BotSidebarEntryDrag } from './BotSidebarEntry'
import { toggleBotGroupOpen } from './bot-sidebar-open-group'

/** A group's entry in the Bots section: its stacked-faces row, then its members while open. */
export function BotSidebarGroupBlock({
  row,
  faces,
  signals,
  isActive,
  activeWorkspaceId,
  drag,
  renameKey,
  onRenameConsumed,
  onOpen,
  onManageMembers,
  onDelete
}: {
  row: BotSidebarGroupRow<Bot, BotGroup, FolderWorkspace>
  /** Every member's bot, as loaded, for the row's faces and second line. */
  faces: readonly Bot[]
  signals: BotGroupMemberSignals
  isActive: boolean
  activeWorkspaceId: string | null
  drag: BotSidebarEntryDrag | undefined
  /** The member row whose name starts renaming, by entry key. */
  renameKey: string | null
  onRenameConsumed: (entryKey: string) => void
  onOpen: () => void
  onManageMembers: () => void
  onDelete: () => void
}): React.JSX.Element {
  return (
    <BotSidebarDragFrame id={row.id} drag={drag}>
      <BotGroupRow
        group={row.group}
        home={row.home}
        members={faces}
        isActive={isActive}
        onOpen={onOpen}
        onManageMembers={onManageMembers}
        onDelete={onDelete}
        dragHandle={drag !== undefined}
        fold={
          row.members.length > 0
            ? { open: row.open, signals, onToggle: () => toggleBotGroupOpen(row.id) }
            : null
        }
      />
      {row.open ? (
        // Members sit one step in: 10px past a top-level row.
        <div className="flex flex-col pl-2.5">
          {row.members.map((member) => (
            <BotSidebarEntry
              key={member.id}
              bot={member.bot}
              home={member.home}
              isActive={activeWorkspaceId === folderWorkspaceKey(member.home.id)}
              onOpen={onOpen}
              beginRename={renameKey === member.id}
              onBeginRenameConsumed={() => onRenameConsumed(member.id)}
            />
          ))}
        </div>
      ) : null}
    </BotSidebarDragFrame>
  )
}
