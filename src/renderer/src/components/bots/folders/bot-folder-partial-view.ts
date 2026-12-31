import { botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import {
  isDividerKey,
  isFolderKey,
  rootOrder,
  withFolderSlots,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'

/** The shared layout as a window with only some of the entries shows it. Never saved. */
export function folderLayoutHere(
  layout: FolderLayout,
  entries: readonly { id: string }[],
  collapsedGroups: ReadonlySet<string>
): FolderLayout {
  const here = new Set(entries.map(({ id }) => id))
  const folders = layout.folders
    .filter((folder) => folder.keys.some((key) => here.has(key)))
    .map((folder) => ({ ...folder, folded: collapsedGroups.has(botFolderFoldKey(folder.id)) }))
  return withFoldersShown(layout, folders, false)
}

/** The layout without the folders whose every listed member is in another window. Never saved. */
export function withoutFoldersElsewhere(
  layout: FolderLayout,
  entries: readonly { id: string }[],
  elsewhere: ReadonlySet<string>
): FolderLayout {
  const listed = new Set(entries.map(({ id }) => id))
  const folders = layout.folders.filter(({ keys }) => {
    const members = keys.filter((key) => listed.has(key))
    return !members.length || members.some((key) => !elsewhere.has(key))
  })
  return withFoldersShown(layout, folders, true)
}

function withFoldersShown(
  { loose, dividers }: FolderLayout,
  folders: BotFolder[],
  keepDividers: boolean
): FolderLayout {
  const shown = new Set(folders.map(({ id }) => `folder:${id}`))
  const nextLoose = loose.filter(
    (key) => (!isFolderKey(key) || shown.has(key)) && (keepDividers || !isDividerKey(key))
  )
  return keepDividers && dividers?.length
    ? { folders, loose: nextLoose, dividers }
    : { folders, loose: nextLoose }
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
  const placed = new Set([...layout.loose, ...layout.folders.flatMap((folder) => folder.keys)])
  const root = inPlace(
    rootOrder(
      layout,
      every.filter((key) => !placed.has(key))
    )
  )
  const byKey = new Map(layout.folders.map((folder) => [`folder:${folder.id}`, folder]))
  const folders = root.filter(isFolderKey).map((key) => byKey.get(key)!)
  return withFolderSlots(
    folders.map((folder) => ({ ...folder, keys: inPlace(folder.keys) })),
    root,
    layout.dividers
  )
}
