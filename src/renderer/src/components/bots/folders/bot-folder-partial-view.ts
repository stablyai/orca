import { botFolderFoldKey } from '../../../../../shared/bots/folders/bot-folder-mirror'
import {
  botFolderKey,
  botFolderPath,
  indexBotFolders,
  isBotFolderKey
} from '#shared/bots/folders/bot-folder-tree'
import { rootOrder, unplacedRootKeys, withRootOrder } from './bot-folder-ops'
import { listBotFolders, type BotFolder, type FolderLayout } from './bot-sidebar-folders'

/** The shared layout as a window with only some of the entries shows it. Never saved. */
export function folderLayoutHere(
  layout: FolderLayout,
  entries: readonly { id: string }[],
  collapsedGroups: ReadonlySet<string>
): FolderLayout {
  const { byKey } = indexBotFolders(layout.folders)
  const here = new Set(
    entries.flatMap(({ id }) => botFolderPath(byKey, id).map((folder) => folder.id))
  )
  const ordered = listBotFolders(layout)
  const empty = new Set<string>()
  for (const { folder } of ordered.toReversed()) {
    if (folder.keys.every((key) => empty.has(key))) {
      empty.add(botFolderKey(folder.id))
    }
  }
  for (const { folder } of ordered) {
    const key = botFolderKey(folder.id)
    const parent = byKey.get(key)
    if (parent && here.has(parent.id) && empty.has(key)) {
      here.add(folder.id)
    }
  }
  const folders = layout.folders
    .filter((folder) => here.has(folder.id))
    .map((folder) => ({ ...folder, folded: collapsedGroups.has(botFolderFoldKey(folder.id)) }))
  return withFoldersShown(layout, folders)
}

/** The layout without the folders whose every listed member is in another window. Never saved. */
export function withoutFoldersElsewhere(
  layout: FolderLayout,
  entries: readonly { id: string }[],
  elsewhere: ReadonlySet<string>
): FolderLayout {
  const listed = new Set(entries.map(({ id }) => id))
  const hidden = new Set<string>()
  for (const { folder } of listBotFolders(layout).toReversed()) {
    const members = folder.keys.filter((key) => isBotFolderKey(key) || listed.has(key))
    if (members.length && members.every((key) => hidden.has(key) || elsewhere.has(key))) {
      hidden.add(botFolderKey(folder.id))
    }
  }
  return withFoldersShown(
    layout,
    layout.folders.filter(({ id }) => !hidden.has(botFolderKey(id)))
  )
}

function withFoldersShown({ loose }: FolderLayout, folders: BotFolder[]): FolderLayout {
  const shown = new Set(folders.map(({ id }) => botFolderKey(id)))
  const keep = (key: string) => !isBotFolderKey(key) || shown.has(key)
  return {
    folders: folders.map((folder) =>
      folder.keys.every(keep) ? folder : { ...folder, keys: folder.keys.filter(keep) }
    ),
    loose: loose.filter(keep)
  }
}

/** `snapshotVisibleOrder` for a window that shows only some rows and folders: those are put in
 *  order among their own places, and the rest stay where they are. */
export function snapshotPartialOrder(
  layout: FolderLayout,
  visibleOrder: readonly string[],
  every: readonly string[]
): FolderLayout {
  const shown = new Set(visibleOrder)
  const inPlace = (keys: readonly string[]): string[] => {
    const here = new Set(keys)
    const seen = visibleOrder.filter((key) => here.has(key))
    let next = 0
    return keys.map((key) => (shown.has(key) ? seen[next++]! : key))
  }
  const { byKey, roots } = indexBotFolders(layout.folders)
  const root = inPlace(rootOrder(layout, roots, unplacedRootKeys(layout, byKey, every)))
  return withRootOrder(
    layout.folders.map((folder) => ({ ...folder, keys: inPlace(folder.keys) })),
    root
  )
}
