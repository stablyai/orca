import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'

export function placeCreatedBotInFolder(
  layout: FolderLayout,
  folderId: string,
  entryKey: string,
  looseOrder: readonly string[],
  expand = true
): FolderLayout {
  const folder = layout.folders.find((f) => f.id === folderId)
  // Another window can move the bot while its avatar is uploading.
  if (
    !folder ||
    layout.loose.includes(entryKey) ||
    layout.folders.some((item) => item.keys.includes(entryKey))
  ) {
    return layout
  }
  const moved = moveToFolder(layout, [entryKey], { folder: folderId }, looseOrder)
  if (!expand || !folder.folded) {
    return moved
  }
  return {
    ...moved,
    folders: moved.folders.map((f) => (f.id === folderId ? { ...f, folded: false } : f))
  }
}
