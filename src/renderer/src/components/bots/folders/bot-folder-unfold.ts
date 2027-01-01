import type { BotFolder, FolderLayout } from './bot-sidebar-folders'

export function unfoldBotFolders(layout: FolderLayout, path: readonly BotFolder[]): FolderLayout {
  const folded = new Set(path.filter((folder) => folder.folded))
  return folded.size
    ? {
        ...layout,
        folders: layout.folders.map((folder) =>
          folded.has(folder) ? { ...folder, folded: false } : folder
        )
      }
    : layout
}
