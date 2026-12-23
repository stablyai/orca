import { snapshotPartialOrder } from './bot-folder-partial-view'
import { reorderFolder, snapshotVisibleOrder, type FolderLayout } from './bot-sidebar-folders'

// Reordering a folder among folders stays in the active sort; placing it among loose bots switches to Manual.
export function applyFolderReorderDrop(
  layout: FolderLayout,
  id: string,
  target: string,
  after: boolean,
  options: {
    manual: boolean
    savedOrder: readonly string[]
    visibleOrder: readonly string[]
    /** `visibleOrder` holds only what this window has of `savedOrder`. */
    partial?: boolean
  }
): { layout: FolderLayout; switchesToManual: boolean } {
  const switchesToManual = !options.manual && !target.startsWith('folder:')
  const base = !switchesToManual
    ? layout
    : options.partial
      ? snapshotPartialOrder(layout, options.visibleOrder, options.savedOrder)
      : snapshotVisibleOrder(layout, options.visibleOrder)
  // Shifting a partial list by folder slots would also move folders it does not show.
  const order =
    options.manual || options.partial
      ? options.savedOrder
      : switchesToManual
        ? options.visibleOrder
        : undefined
  const moved = reorderFolder(base, id, target, after, order)
  if (moved === base) {
    return { layout, switchesToManual: false }
  }
  return { layout: moved, switchesToManual }
}
