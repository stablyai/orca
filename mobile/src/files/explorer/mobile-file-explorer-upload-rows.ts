import type { FileExplorerRow } from './file-tree'
import type { UploadRow } from './mobile-file-explorer-upload-queue'

/** An upload shown inside the folder it goes to, until the real row replaces it. */
export type UploadNode = {
  id: string
  relativePath: string
  depth: number
  kind: 'upload'
  upload: UploadRow
  showDestination?: true
}

/** Search has no collapsed folders. Keep progress visible when its destination falls out of results. */
export function withUploadRows(
  rows: FileExplorerRow[],
  uploads: readonly UploadRow[],
  view: ReadonlySet<string> | 'search'
): FileExplorerRow[] {
  if (uploads.length === 0) {
    return rows
  }
  const node = (upload: UploadRow, depth: number): UploadNode => ({
    id: `upload:${upload.id}`,
    relativePath: upload.parent ? `${upload.parent}/${upload.name}` : upload.name,
    depth,
    kind: 'upload',
    upload
  })
  const merged: FileExplorerRow[] = []
  const placed = new Set<string>()
  for (const row of rows) {
    merged.push(row)
    if (
      row.kind === 'directory' &&
      (view === 'search' || view.has(row.folderChain?.[0] ?? row.relativePath))
    ) {
      for (const upload of uploads) {
        if (upload.parent === row.relativePath) {
          merged.push(node(upload, row.depth + 1))
          placed.add(upload.id)
        } else if (row.folderChain?.includes(upload.parent)) {
          // The upload belongs to an earlier folder in a compacted chain, not inside its tail row.
          merged.push({ ...node(upload, row.depth), showDestination: true })
          placed.add(upload.id)
        }
      }
    }
  }
  const topLevel: UploadNode[] = []
  for (const upload of uploads) {
    if (upload.parent === '') {
      topLevel.push(node(upload, 0))
    } else if (
      !placed.has(upload.id) &&
      (view === 'search' ||
        upload.status === 'clash' ||
        upload.status === 'offline' ||
        upload.status === 'failed' ||
        upload.status === 'unconfirmed')
    ) {
      topLevel.push({ ...node(upload, 0), showDestination: true })
    }
  }
  return topLevel.length > 0 ? [...topLevel, ...merged] : merged
}
