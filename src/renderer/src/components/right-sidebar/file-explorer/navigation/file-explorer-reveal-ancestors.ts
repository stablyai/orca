import { dirname } from '@/lib/path'
import { useAppStore } from '@/store/index'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'

export function expandRevealAncestors(worktreeId: string, ancestorDirs: readonly string[]): void {
  useAppStore.setState((state) => {
    const currentExpanded = state.expandedDirs[worktreeId] ?? new Set<string>()
    if (ancestorDirs.every((dirPath) => currentExpanded.has(dirPath))) {
      return state
    }
    return {
      expandedDirs: {
        ...state.expandedDirs,
        [worktreeId]: new Set([...currentExpanded, ...ancestorDirs])
      }
    }
  })
}

/** A listed folder under expanded ancestors that still has no row is hidden by a setting. */
export function isRevealBehindHiddenFolder(
  ancestorDirs: readonly string[],
  expanded: ReadonlySet<string>,
  dirCache: Readonly<Record<string, DirCache>>,
  loadingDirPaths: ReadonlySet<string>,
  rowProjection: Pick<FileExplorerRowProjection, 'hasPath'>
): boolean {
  const missing = ancestorDirs.find((dirPath) => !rowProjection.hasPath(dirPath))
  if (missing === undefined || !ancestorDirs.every((dirPath) => expanded.has(dirPath))) {
    return false
  }
  const parent = dirname(missing)
  return (
    !loadingDirPaths.has(parent) &&
    dirCache[parent]?.children.some((row) => row.path === missing) === true
  )
}
