export type BotSidebarDragSource = {
  kind: 'folder' | 'entry' | 'member'
  entryKind?: 'bot' | 'group'
  /** True when the row sits under a group chat rather than a folder or the root. */
  underGroup: boolean
}

export const BOT_SIDEBAR_LEAVE_GROUP_TARGET = 'leave-group'
export const BOT_SIDEBAR_FOLDER_ROOT_TARGET = 'folder-root'

export type BotSidebarDropTarget = 'leave-group' | 'folder' | 'bot' | 'group' | 'sort'

export type BotSidebarDropAction =
  | 'move-to-folder'
  | 'remove-from-group'
  | 'add-to-group'
  | 'create-group'
  | 'reorder'
  | 'blocked'

/** A group link only changes membership: it never moves, groups, or deletes the bot itself. */
export function botSidebarDropAction(
  source: BotSidebarDragSource,
  target: BotSidebarDropTarget
): BotSidebarDropAction {
  if (source.kind === 'folder') {
    return 'blocked'
  }
  if (target === 'leave-group') {
    return source.entryKind === 'bot' && source.underGroup ? 'remove-from-group' : 'blocked'
  }
  if (source.kind === 'member') {
    return target === 'group' && source.entryKind === 'bot' ? 'add-to-group' : 'blocked'
  }
  if (target === 'folder') {
    return 'move-to-folder'
  }
  if (target === 'group') {
    return source.entryKind === 'bot' ? 'add-to-group' : 'reorder'
  }
  if (target === 'bot') {
    return source.entryKind === 'bot' ? 'create-group' : 'reorder'
  }
  return 'reorder'
}
