import type { FileExplorerRow } from './file-tree'
import type { UploadRow } from './mobile-file-explorer-upload-queue'
import { withUploadRows } from './mobile-file-explorer-upload-rows'

/** Rows the explorer shows, with uploads kept under their folders or surfaced when stalled. */
export function mobileFileExplorerRowsForDisplay(args: {
  filtering: boolean
  treeRows: readonly FileExplorerRow[]
  searchRows: readonly FileExplorerRow[]
  uploads: readonly UploadRow[]
  expanded: ReadonlySet<string>
}): FileExplorerRow[] {
  return withUploadRows(
    args.filtering ? [...args.searchRows] : [...args.treeRows],
    args.uploads,
    args.expanded
  )
}
