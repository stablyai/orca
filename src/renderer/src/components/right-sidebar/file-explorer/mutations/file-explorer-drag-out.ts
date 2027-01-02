import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { filesystemPathToFileUri } from '#shared/file-links/file-uri-path'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { getTopLevelWorkspaceFilePaths } from '@/lib/files/drop/workspace-file-drag'
import { basename, getRelativePathInsideRoot, joinPath } from '@/lib/path'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'

// Chromium's DownloadURL lets external apps receive the file while Orca targets keep reading the internal MIME types.
const DOWNLOAD_URL_MIME = 'DownloadURL'

/** The row's operation owner, not the repo's connection, decides whether the file is on this disk. */
export function canDragOutFile(node: TreeNode, dragPathCount: number): boolean {
  return (
    !node.isDirectory &&
    dragPathCount === 1 &&
    node.operationOwner?.kind === 'local' &&
    // DownloadURL splits on ':', so a colon in the name would corrupt the file URL.
    !node.name.includes(':') &&
    !isPairedWebClientWindow()
  )
}

export function writeFileExplorerDragOut(
  dataTransfer: Pick<DataTransfer, 'setData'>,
  node: TreeNode
): void {
  dataTransfer.setData(
    DOWNLOAD_URL_MIME,
    `application/octet-stream:${node.name}:${filesystemPathToFileUri(node.path)}`
  )
}

let nativeDragPaths: ReadonlySet<string> = new Set()

function clearNativeDragPaths(): void {
  nativeDragPaths = new Set()
}

/** Ctrl+Shift (Cmd+Shift on Mac) picks an OS drag, which replaces the in-app one and so can't be the default. */
export function startNativeFileDragIfRequested(
  event: React.DragEvent<HTMLElement>,
  paths: readonly string[],
  executionHostId: string | null | undefined
): boolean {
  const modifier = isMacUserAgent() ? event.metaKey : event.ctrlKey
  if (!modifier || !event.shiftKey || executionHostId !== 'local' || isPairedWebClientWindow()) {
    return false
  }
  event.preventDefault()
  const files = getTopLevelWorkspaceFilePaths(paths)
  nativeDragPaths = new Set(files.map(normalizeRuntimePathForComparison))
  // The cancelled dragstart gets no dragend, so the next press marks the drag as over.
  window.addEventListener('pointerdown', clearNativeDragPaths, { capture: true, once: true })
  window.api.app.startNativeFileDrag(files).catch((error: unknown) => {
    console.warn('[file-explorer] native file drag failed', error)
  })
  return true
}

/** Call once per drop: later drops of the same files are ordinary imports. */
export function takeNativeDragPaths(): ReadonlySet<string> {
  const paths = nativeDragPaths
  clearNativeDragPaths()
  return paths
}

/** An OS drag released on its own folder would import duplicates, and a folder released inside itself would fail. */
export function isNativeDragBackInPlace(
  dragPaths: ReadonlySet<string>,
  path: string,
  destinationDir: string
): boolean {
  const source = normalizeRuntimePathForComparison(path)
  return (
    dragPaths.has(source) &&
    (getRelativePathInsideRoot(destinationDir, path) !== null ||
      normalizeRuntimePathForComparison(joinPath(destinationDir, basename(path))) === source)
  )
}
