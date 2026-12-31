import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import { botFolderId } from '#shared/bots/folders/bot-folder-tree'
import type { FoldResults } from './bot-folder-settlement'
import type { BotFolder, FolderLayout } from './bot-sidebar-folders'

// Reuse the layout index and member encodings across all results from one departure.
export function branchReader(folders: readonly BotFolder[]) {
  const { byKey } = indexBotFolders(folders)
  const rows = Map.groupBy(folders, (item) => item.id)
  const children = Map.groupBy(folders, (item) => byKey.get(botFolderKey(item.id))?.id)
  const encoded = new Map<BotFolder, string>()
  return (id: string) => {
    const parents = botFolderPath(byKey, botFolderKey(id)).map((parent) => parent.id)
    const subtree = new Set(rows.get(id))
    const members: string[] = []
    for (const folder of subtree) {
      for (const child of children.get(folder.id) ?? []) {
        subtree.add(child)
      }
      let entry = encoded.get(folder)
      if (entry === undefined) {
        entry = JSON.stringify([folder.id, folder.keys.toSorted()])
        encoded.set(folder, entry)
      }
      members.push(entry)
    }
    return JSON.stringify([parents, members.sort()])
  }
}

export function settledFolderClicks(folders: readonly BotFolder[], result?: FoldResults) {
  const settled = new Map(result?.settled)
  if (result?.branches) {
    const branches = new Map(result.branches)
    const branch = branchReader(folders)
    for (const id of settled.keys()) {
      if (branches.get(id) !== branch(id)) {
        settled.delete(id)
      }
    }
  }
  return settled
}

export function unchangedFolderBranches(before: FolderLayout, next: FolderLayout) {
  const previous = indexBotFolders(before.folders)
  const current = indexBotFolders(next.folders)
  const unchanged = new Set(current.byId.keys())
  const moved = new Set<string>()
  for (const { id, keys } of next.folders) {
    const key = botFolderKey(id)
    if (previous.byKey.get(key)?.id !== current.byKey.get(key)?.id) {
      moved.add(id)
    }
    const prior = previous.byId.get(id)
    if (
      prior &&
      keys.length === prior.keys.length &&
      keys.every((k) => previous.byKey.get(k) === prior)
    ) {
      continue
    }
    // A changed member invalidates its containing branch, up to the root.
    let parent = current.byId.get(id)
    while (parent && unchanged.delete(parent.id)) {
      parent = current.byKey.get(botFolderKey(parent.id))
    }
  }
  // A moved folder also changes the path of every folder below it.
  for (const id of moved) {
    unchanged.delete(id)
    for (const key of current.byId.get(id)?.keys ?? []) {
      const child = botFolderId(key)
      if (child !== undefined) {
        moved.add(child)
      }
    }
  }
  return unchanged
}
