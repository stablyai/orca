import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'

// Files a newly created bot like a move into the folder and unfolds it; a deleted folder leaves it loose.
export function placeCreatedBotInFolder(
  layout: FolderLayout,
  folderId: string,
  entryKey: string,
  looseOrder: readonly string[] = []
): FolderLayout {
  const folder = layout.folders.find((f) => f.id === folderId)
  if (!folder) {
    return layout
  }
  const moved = moveToFolder(layout, [entryKey], { folder: folderId }, looseOrder)
  if (!folder.folded) {
    return moved
  }
  return {
    ...moved,
    folders: moved.folders.map((f) => (f.id === folderId ? { ...f, folded: false } : f))
  }
}
