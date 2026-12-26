import type { AppState } from '@/store/types'
import { parentDirForWatchPath } from '@/lib/files/explorer/file-explorer-watch-path'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import {
  getEditorExternalWatchTargetKey,
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'
import type { ExplorerLinkedFolders } from './explorer-linked-folders'

const NO_EXPLORER_LINKS: ExplorerLinkedFolders = new Map()
let cachedOpenFiles: AppState['openFiles'] | null = null
let cachedTargets: readonly EditorExternalWatchTarget[] | null = null
let cachedExplorerLinks = NO_EXPLORER_LINKS
let cachedKey = '[]'

/** Whether a local workspace at this folder, or an open tab directly in it, needs its watch whatever the folder's size. */
export function isFolderWatchNeeded(
  folderPath: string,
  targets: readonly EditorExternalWatchTarget[],
  openFiles: AppState['openFiles']
): boolean {
  const folderKey = normalizeRuntimePathForComparison(folderPath)
  const isFolder = (path: string): boolean => normalizeRuntimePathForComparison(path) === folderKey
  return targets.some(
    ({ worktreeId, worktreePath }) =>
      isFolder(worktreePath) ||
      openFiles.some(
        (file) =>
          file.worktreeId === worktreeId &&
          getOpenFileRuntimeOwner(file) === null &&
          !isVirtualEditorFile(file) &&
          isFolder(parentDirForWatchPath(file.filePath))
      )
  )
}

/** Stable key of (local target, tab folder or expanded Explorer link below its root) pairs, so edits to tab content don't re-run the sync. */
export function selectLocalTabFoldersKey(
  openFiles: AppState['openFiles'],
  targets: readonly EditorExternalWatchTarget[],
  explorerLinks: ExplorerLinkedFolders = NO_EXPLORER_LINKS
): string {
  if (
    openFiles === cachedOpenFiles &&
    targets === cachedTargets &&
    explorerLinks === cachedExplorerLinks
  ) {
    return cachedKey
  }
  const localTargetsById = new Map<string, EditorExternalWatchTarget[]>()
  for (const target of targets) {
    // Why: SSH and runtime workspaces watch through their host, not this renderer's local watcher.
    if (target.runtimeEnvironmentId === null && target.connectionId === undefined) {
      localTargetsById.set(target.worktreeId, [
        ...(localTargetsById.get(target.worktreeId) ?? []),
        target
      ])
    }
  }
  const entries = new Set<string>()
  for (const file of openFiles) {
    const fileTargets = localTargetsById.get(file.worktreeId)
    if (!fileTargets || getOpenFileRuntimeOwner(file) !== null || isVirtualEditorFile(file)) {
      continue
    }
    // Why not dirname: a POSIX name may contain a backslash.
    const folder = parentDirForWatchPath(file.filePath)
    for (const target of fileTargets) {
      if (relativePathInsideRoot(target.worktreePath, folder)) {
        // Why JSON: paths may contain any delimiter a joined string could use.
        entries.add(JSON.stringify([getEditorExternalWatchTargetKey(target), folder]))
      }
    }
  }
  for (const [worktreeId, paths] of explorerLinks) {
    for (const target of localTargetsById.get(worktreeId) ?? []) {
      for (const path of paths) {
        if (relativePathInsideRoot(target.worktreePath, path)) {
          entries.add(JSON.stringify([getEditorExternalWatchTargetKey(target), path]))
        }
      }
    }
  }
  cachedOpenFiles = openFiles
  cachedTargets = targets
  cachedExplorerLinks = explorerLinks
  cachedKey = JSON.stringify([...entries].sort())
  return cachedKey
}
