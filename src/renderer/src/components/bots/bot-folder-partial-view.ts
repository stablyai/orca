import { isFolderKey, rootOrder, withFolderSlots, type FolderLayout } from './bot-sidebar-folders'

/** A folder's fold in windows other than main, kept with that window's other folds. */
export const botFolderFoldKey = (id: string): string => `bot-folder:${id}`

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
  const shown = new Set(folders.map(({ id }) => `folder:${id}`))
  return { folders, loose: layout.loose.filter((key) => !isFolderKey(key) || shown.has(key)) }
}

/** `snapshotVisibleOrder` for a window that sees only some of `every` entry: those are put in
 *  order among their own places, and the rest stay where they are. */
export function snapshotPartialOrder(
  layout: FolderLayout,
  visibleOrder: readonly string[],
  every: readonly string[]
): FolderLayout {
  const rank = new Map(visibleOrder.map((key, index) => [key, index]))
  const inPlace = (keys: readonly string[]): string[] => {
    const seen = keys.filter((key) => rank.has(key)).sort((a, b) => rank.get(a)! - rank.get(b)!)
    let next = 0
    return keys.map((key) => (rank.has(key) ? seen[next++]! : key))
  }
  const placed = new Set([...layout.loose, ...layout.folders.flatMap((folder) => folder.keys)])
  const unplaced = every.filter((key) => !placed.has(key))
  return withFolderSlots(
    layout.folders.map((folder) => ({ ...folder, keys: inPlace(folder.keys) })),
    inPlace(rootOrder(layout, unplaced))
  )
}
