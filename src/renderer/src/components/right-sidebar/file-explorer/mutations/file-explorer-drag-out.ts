import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { filesystemPathToFileUri } from '#shared/file-links/file-uri-path'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { getTopLevelWorkspaceFilePaths } from '@/lib/files/drop/workspace-file-drag'
import { dirname } from '@/lib/path'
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

let lastNativeDragPaths: ReadonlySet<string> = new Set()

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
  lastNativeDragPaths = new Set(files.map(normalizeRuntimePathForComparison))
  window.api.app.startNativeFileDrag(files).catch((error: unknown) => {
    console.warn('[file-explorer] native file drag failed', error)
  })
  return true
}

/** An OS drag released on the folder it came from would otherwise import duplicates. */
export function isNativeDragBackInPlace(path: string, destinationDir: string): boolean {
  return (
    lastNativeDragPaths.has(normalizeRuntimePathForComparison(path)) &&
    normalizeRuntimePathForComparison(dirname(path)) ===
      normalizeRuntimePathForComparison(destinationDir)
  )
}
