import { snapshotPartialOrder } from './bot-folder-partial-view'
import {
  isFolderKey,
  moveToFolder,
  reorderFolder,
  snapshotVisibleOrder,
  type FolderLayout
} from './bot-sidebar-folders'
import { folderOf } from './bot-folder-drop-plan'

export type DropOrder = {
  /** In saved order, the entries a drop may place. */
  savedOrder: readonly string[]
  /** The entries as shown; with `partial`, after the folders shown. */
  visibleOrder: readonly string[]
  /** The window shows only some of the layout. */
  partial?: boolean
}

/** What a drop that switches to Manual edits: the layout as it is shown, and the order to place in. */
export function manualDropBase(
  layout: FolderLayout,
  { savedOrder, visibleOrder, partial }: DropOrder
): { base: FolderLayout; order: readonly string[] } {
  return partial
    ? { base: snapshotPartialOrder(layout, visibleOrder, savedOrder), order: savedOrder }
    : { base: snapshotVisibleOrder(layout, visibleOrder), order: visibleOrder }
}

// Reordering a folder among folders stays in the active sort; placing it among loose bots switches to Manual.
export function applyFolderReorderDrop(
  layout: FolderLayout,
  id: string,
  target: string,
  after: boolean,
  options: DropOrder & { manual: boolean }
): { layout: FolderLayout; switchesToManual: boolean } {
  const switchesToManual = !options.manual && !isFolderKey(target)
  // Shifting a partial list by folder slots would also move folders it does not show.
  const { base, order } = switchesToManual
    ? manualDropBase(layout, options)
    : { base: layout, order: options.manual || options.partial ? options.savedOrder : undefined }
  const parent = folderOf(base, target)
  const moved =
    folderOf(base, id) === parent
      ? reorderFolder(base, id, target, after, order)
      : moveToFolder(base, [id], { folder: parent, relativeTo: target, after }, order)
  if (moved === base) {
    return { layout, switchesToManual: false }
  }
  return { layout: moved, switchesToManual }
}
