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
import type { BotGroupJoinDrag } from './use-bot-group-join-drag'

// Members keep the room's order, so their drag only joins another group; no reorder measures them.
const MEMBER_DRAG_BUCKET = 'bots:group-members'

/** A group's entry in the Bots section: its stacked-faces row, then its members while open. */
export function BotSidebarGroupBlock({
  row,
  faces,
  signals,
  isActive,
  activeWorkspaceId,
  drag,
  join,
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
  /** Set while rows can drag: a bot dropped on this row joins the group. */
  join: BotGroupJoinDrag | null
  /** The member row whose name starts renaming, by entry key. */
  renameKey: string | null
  onRenameConsumed: (entryKey: string) => void
  onOpen: () => void
  onManageMembers: () => void
  onDelete: () => void
}): React.JSX.Element {
  const memberDrag = (member: (typeof row.members)[number], index: number) =>
    join
      ? ({
          index,
          bucket: MEMBER_DRAG_BUCKET,
          dragging: join.draggingId === member.id,
          settling: false,
          offset: 0,
          onPointerDown: (event) =>
            join.begin(
              event,
              { key: member.id, id: member.bot.id, hostId: member.bot.hostId },
              true
            )
        } satisfies BotSidebarEntryDrag)
      : undefined
  return (
    <BotSidebarDragFrame id={row.id} drag={drag}>
      {/* The row a dragged bot drops on to join; only the row, never the members under it. */}
      <div data-bot-group-drop-target={row.id}>
        <BotGroupRow
          group={row.group}
          home={row.home}
          members={faces}
          isActive={isActive}
          onOpen={onOpen}
          onManageMembers={onManageMembers}
          onDelete={onDelete}
          dragHandle={drag !== undefined}
          dropTarget={join?.targetId === row.id}
          fold={
            row.members.length > 0
              ? { open: row.open, signals, onToggle: () => toggleBotGroupOpen(row.id) }
              : null
          }
        />
      </div>
      {row.open ? (
        // Members sit one step in: 10px past a top-level row.
        <div className="flex flex-col pl-2.5">
          {row.members.map((member, index) => (
            <BotSidebarEntry
              key={member.id}
              bot={member.bot}
              home={member.home}
              isActive={activeWorkspaceId === folderWorkspaceKey(member.home.id)}
              onOpen={onOpen}
              drag={memberDrag(member, index)}
              beginRename={renameKey === member.id}
              onBeginRenameConsumed={() => onRenameConsumed(member.id)}
            />
          ))}
        </div>
      ) : null}
    </BotSidebarDragFrame>
  )
}
