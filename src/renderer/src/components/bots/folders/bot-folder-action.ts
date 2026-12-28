import type { FolderAction } from './BotFolderMenu'
import { botFolderKey } from '#shared/bots/folders/bot-folder-tree'
import {
  createBotFolder,
  deleteBotFolder,
  folderNameKey,
  moveToFolder,
  unfoldFolderPath,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'

export type BotFolderAppearance = Pick<BotFolder, 'icon' | 'color'>

export function isFolderNameTaken(
  layout: FolderLayout,
  name: string,
  action: FolderAction
): boolean {
  const nameKey = folderNameKey(name)
  const ownId = action.kind === 'new' ? undefined : action.folder.id
  const parent =
    action.kind === 'new'
      ? layout.folders.find((f) => f.id === action.parentId)
      : layout.folders.find((f) => f.keys.includes(botFolderKey(action.folder.id)))
  return layout.folders.some(
    (f) =>
      f.id !== ownId &&
      folderNameKey(f.name) === nameKey &&
      (!parent || parent.keys.includes(botFolderKey(f.id)))
  )
}

function patchFolder(layout: FolderLayout, id: string, patch: Partial<BotFolder>): FolderLayout {
  return {
    ...layout,
    folders: layout.folders.map((f) => (f.id === id ? { ...f, ...patch } : f))
  }
}

/** Applies a dialog's action to the stored layout, or returns that same layout when it no longer fits. */
export function applyBotFolderAction(
  layout: FolderLayout,
  {
    action,
    id,
    name,
    appearance,
    chosen,
    order,
    unfoldsHere
  }: {
    action: FolderAction
    /** The action's folder, or the one to create. */
    id: string
    name: string
    appearance: BotFolderAppearance
    chosen: readonly string[]
    order: readonly string[]
    unfoldsHere: boolean
  }
): FolderLayout {
  if (action.kind === 'new') {
    if (isFolderNameTaken(layout, name, action)) {
      return layout
    }
    const next: BotFolder = { id, name: name.trim(), ...appearance, folded: false, keys: [] }
    const created = createBotFolder(layout, next, action.parentId ?? null)
    if (created === layout) {
      return layout
    }
    const moved = chosen.length ? moveToFolder(created, chosen, { folder: id }, order) : created
    return !unfoldsHere && action.parentId !== undefined
      ? unfoldFolderPath(moved, botFolderKey(id))
      : moved
  }

  const { folder } = action
  const current = layout.folders.find((f) => f.id === id)
  if (!current || current.name !== folder.name) {
    return layout
  }
  switch (action.kind) {
    case 'rename':
      return isFolderNameTaken(layout, name, action)
        ? layout
        : patchFolder(layout, id, { name: name.trim() })
    case 'icon':
      return current.color !== folder.color ||
        JSON.stringify(current.icon) !== JSON.stringify(folder.icon)
        ? layout
        : patchFolder(layout, id, appearance)
    case 'delete': {
      const original = new Set(folder.keys)
      return current.keys.some((key) => !original.has(key))
        ? layout
        : deleteBotFolder(layout, id, order)
    }
    case 'add': {
      const moved = moveToFolder(
        unfoldsHere ? layout : patchFolder(layout, id, { folded: false }),
        chosen,
        { folder: id },
        order
      )
      const revealKey = chosen[0]
      return !unfoldsHere && revealKey ? unfoldFolderPath(moved, revealKey) : moved
    }
  }
}
