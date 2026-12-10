import { toast } from 'sonner'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { BotSidebarTreeRow } from '../../../../shared/bots/bot-sidebar-folder-rows'
import { getBotSidebarGroupFoldKey } from '../../../../shared/bots/bot-sidebar-group-folds'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  BOT_SIDEBAR_LEAVE_GROUP_TARGET,
  botSidebarDropAction,
  type BotSidebarDropTarget
} from './bot-sidebar-drop-targets'
import { changeSidebarGroupMembership } from './bot-sidebar-group-membership'
import { botErrorMessage, botErrorText } from './bot-presentation'
import { moveBotSidebarEntriesToFolder, unfoldBotSidebarEntry } from './unfold-bot-sidebar-folders'

export type BotSidebarTreeEntry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>
export type BotSidebarTreeEntryRow = BotSidebarTreeRow<BotSidebarTreeEntry>
type NonFolderRow = Exclude<BotSidebarTreeEntryRow, { kind: 'folder' }>

export function botSidebarDropTargetKind(
  leavingGroup: boolean,
  folderId: string | undefined,
  target: BotSidebarTreeEntryRow | undefined
): BotSidebarDropTarget {
  if (leavingGroup) {
    return 'leave-group'
  }
  if (folderId || target?.kind === 'folder') {
    return 'folder'
  }
  if (target?.kind === 'entry' && target.entry.kind === 'group') {
    return 'group'
  }
  if (target?.kind === 'member' || (target?.kind === 'entry' && target.entry.kind === 'bot')) {
    return 'bot'
  }
  return 'sort'
}

/** Runs a committed sidebar drop; a bot's body and a group link act on different things. */
export function commitBotSidebarDrop({
  row,
  target,
  targetId,
  sourceParentGroupId,
  sourceGroup,
  selectedEntryKeys,
  onCreateGroup,
  onRemoveLink
}: {
  row: NonFolderRow
  target: BotSidebarTreeEntryRow | undefined
  targetId: string
  sourceParentGroupId: string | null
  sourceGroup: BotGroup | undefined
  selectedEntryKeys: readonly string[]
  onCreateGroup: (members: readonly Bot[]) => void
  onRemoveLink: (group: BotGroup, bot: Bot) => void
}): void {
  const targetKind = botSidebarDropTargetKind(
    targetId === BOT_SIDEBAR_LEAVE_GROUP_TARGET,
    undefined,
    target
  )
  switch (
    botSidebarDropAction(
      {
        kind: row.kind,
        entryKind: row.entry.kind,
        underGroup: sourceParentGroupId !== null
      },
      targetKind
    )
  ) {
    case 'move-to-folder': {
      if (target?.kind !== 'folder') {
        return
      }
      const keys =
        row.kind === 'entry' && selectedEntryKeys.includes(row.entry.id)
          ? selectedEntryKeys
          : [row.entry.id]
      void moveBotSidebarEntriesToFolder(keys, target.folder.id).catch((error: unknown) =>
        toast.error(botErrorMessage(error))
      )
      return
    }
    case 'remove-from-group': {
      if (row.entry.kind === 'bot' && sourceGroup) {
        onRemoveLink(sourceGroup, row.entry.bot)
      }
      return
    }
    case 'add-to-group': {
      if (
        row.entry.kind !== 'bot' ||
        !target ||
        target.kind === 'folder' ||
        target.entry.kind !== 'group'
      ) {
        return
      }
      void changeSidebarGroupMembership(target.entry.group, row.entry.bot, true)
        .then(() => unfoldBotSidebarEntry(target.id, [getBotSidebarGroupFoldKey(target.id)]))
        .catch((error: unknown) => toast.error(botErrorText(error)))
      return
    }
    case 'create-group': {
      if (
        row.entry.kind === 'bot' &&
        target &&
        target.kind !== 'folder' &&
        target.entry.kind === 'bot'
      ) {
        onCreateGroup([target.entry.bot, row.entry.bot])
      }
      break
    }
    case 'blocked':
    case 'reorder':
      break
  }
}
