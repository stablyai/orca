import React from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type {
  BotGroupMemberSignals,
  BotSidebarGroupRow
} from '../../../../shared/bots/bot-sidebar-group-rows'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { toggleBotGroupOpen } from './bot-sidebar-open-group'
import type { BotSidebarRowSelection } from './use-bot-sidebar-selection'

type GroupRow = BotSidebarGroupRow<Bot, BotGroup, FolderWorkspace>

/** A group's entry in the Bots section: its stacked-faces row, then its members while open. */
export function BotSidebarGroupBlock({
  row,
  rowRef,
  faces,
  signals,
  isActive,
  renderBot,
  drag,
  dropTarget,
  beginRename,
  onBeginRenameConsumed,
  selection,
  onOpen,
  onManageMembers,
  onDelete
}: {
  row: GroupRow
  rowRef?: React.Ref<HTMLDivElement>
  /** Every member's bot, as loaded, for the row's faces and second line. */
  faces: readonly Bot[]
  signals: BotGroupMemberSignals
  isActive: boolean
  renderBot: (member: GroupRow['members'][number], index: number) => React.ReactNode
  drag: BotSidebarEntryDrag | undefined
  dropTarget: boolean
  beginRename: boolean
  onBeginRenameConsumed: () => void
  selection: BotSidebarRowSelection
  onOpen: () => void
  onManageMembers: () => void
  onDelete: () => void
}): React.JSX.Element {
  return (
    <BotSidebarDragFrame id={row.id} drag={drag} rowRef={rowRef}>
      {/* The row a dragged bot drops on to join; only the row, never the members under it. */}
      <div data-bot-group-drop-target={drag ? row.id : undefined}>
        <BotGroupRow
          group={row.group}
          home={row.home}
          members={faces}
          isActive={isActive}
          onOpen={onOpen}
          onManageMembers={onManageMembers}
          onDelete={onDelete}
          dragHandle={drag !== undefined}
          dropTarget={dropTarget}
          beginRename={beginRename}
          onBeginRenameConsumed={onBeginRenameConsumed}
          selection={selection}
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
            <React.Fragment key={member.id}>{renderBot(member, index)}</React.Fragment>
          ))}
        </div>
      ) : null}
    </BotSidebarDragFrame>
  )
}
