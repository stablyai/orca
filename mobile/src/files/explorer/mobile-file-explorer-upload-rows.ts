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

/** Keep uploads in their folder when visible, and surface otherwise hidden stalled uploads at the top. */
export function withUploadRows(
  rows: FileExplorerRow[],
  uploads: readonly UploadRow[],
  expanded: ReadonlySet<string>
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
    if (row.kind === 'directory' && expanded.has(row.folderChain?.[0] ?? row.relativePath)) {
      for (const upload of uploads) {
        if (upload.parent === row.relativePath || row.folderChain?.includes(upload.parent)) {
          merged.push(node(upload, row.depth + 1))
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
      (upload.status === 'clash' ||
        upload.status === 'offline' ||
        upload.status === 'failed' ||
        upload.status === 'unconfirmed')
    ) {
      topLevel.push({ ...node(upload, 0), showDestination: true })
    }
  }
  return topLevel.length > 0 ? [...topLevel, ...merged] : merged
}
