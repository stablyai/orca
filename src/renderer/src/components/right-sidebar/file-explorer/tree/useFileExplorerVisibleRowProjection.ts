import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { isDotfileRelativePath } from './file-explorer-entries'
import type { DirCache, TreeNode } from './file-explorer-types'
import {
  createFileExplorerRowProjectionFromParts,
  type FileExplorerRowProjection
} from './file-explorer-row-projection'
import {
  buildIgnoredSet,
  isPathIgnored
} from '../../../../../../shared/git/status/git-path-decoration'
import { useFileExplorerIgnoredPaths } from './use-file-explorer-ignored-paths'
import { createCompactFileExplorerRowProjection } from './file-explorer-compact-folders'

const EMPTY_RELATIVE_PATHS: string[] = []

type VisibleFileExplorerRowProjectionOptions = {
  ignoredSet: Set<string>
  showDotfiles: boolean
  showGitIgnoredFiles: boolean
  /** Folds each folder whose only visible child is a folder into that child's row. */
  compactFolders?: boolean
  /** Ends a folded chain at this folder: an open create input belongs under its own row. */
  compactFoldersStopPath?: string | null
}

type VisibleFileExplorerRowProjectionInput = {
  dirCache: Record<string, DirCache>
  expanded: Set<string>
  worktreePath: string | null
  displayRootPath?: string | null
}

/** Collects worktree-relative paths beneath the displayed root, respecting expanded folders and dotfile visibility. */
export function getFileExplorerIgnoredQueryRelativePaths(
  input: VisibleFileExplorerRowProjectionInput,
  showDotfiles: boolean
): string[] {
  const { dirCache, expanded, worktreePath, displayRootPath = worktreePath } = input
  if (!worktreePath) {
    return []
  }

  const relativePaths: string[] = []
  const visitChildren = (parentPath: string): void => {
    const cached = dirCache[parentPath]
    if (!cached?.children) {
      return
    }
    for (const row of cached.children) {
      if (!showDotfiles && isDotfileRelativePath(row.relativePath, worktreePath)) {
        continue
      }
      relativePaths.push(row.relativePath)
      if (row.isDirectory && expanded.has(row.path)) {
        visitChildren(row.path)
      }
    }
  }
  if (displayRootPath) {
    visitChildren(displayRootPath)
  }
  return relativePaths
}

/** Projects the displayed subtree without rebasing row paths, including when filename filtering synthesizes nodes. */
export function createVisibleFileExplorerRowProjection(
  input: VisibleFileExplorerRowProjectionInput,
  options: VisibleFileExplorerRowProjectionOptions
): FileExplorerRowProjection {
  const { dirCache, expanded, worktreePath, displayRootPath = worktreePath } = input
  const visibleFlatRows: TreeNode[] = []
  const rowsByPath = new Map<string, TreeNode>()
  if (!worktreePath) {
    return createFileExplorerRowProjectionFromParts(visibleFlatRows, rowsByPath)
  }
  const shouldHideRow = (row: TreeNode): boolean => {
    if (!options.showDotfiles && isDotfileRelativePath(row.relativePath, worktreePath)) {
      return true
    }
    return !options.showGitIgnoredFiles && isPathIgnored(options.ignoredSet, row.relativePath)
  }

  const visitChildren = (parentPath: string): void => {
    const cached = dirCache[parentPath]
    if (!cached?.children) {
      return
    }
    for (const row of cached.children) {
      if (shouldHideRow(row)) {
        continue
      }
      visibleFlatRows.push(row)
      rowsByPath.set(row.path, row)
      if (row.isDirectory && expanded.has(row.path)) {
        visitChildren(row.path)
      }
    }
  }
  if (displayRootPath) {
    visitChildren(displayRootPath)
  }

  if (options.compactFolders) {
    return createCompactFileExplorerRowProjection(
      visibleFlatRows,
      // Folding a failed read away would hide its error row.
      (row) =>
        row.path === options.compactFoldersStopPath || dirCache[row.path]?.error !== undefined
    )
  }
  return createFileExplorerRowProjectionFromParts(visibleFlatRows, rowsByPath)
}

function relativePathListsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

/** Retain equal path-list identity across dirCache wave commits to avoid repeated uncancellable whole-tree ignore queries. */
function useContentStableRelativePaths(relativePaths: string[]): string[] {
  const prevRef = useRef<string[] | null>(null)
  const prev = prevRef.current
  // Publish the returned stable identity; publishing input leaves a one-commit lag that recreates wave churn.
  const stable = prev && relativePathListsEqual(prev, relativePaths) ? prev : relativePaths
  // Publish after commit to keep render pure; new lists may lose stability, never freshness.
  useEffect(() => {
    prevRef.current = stable
  }, [stable])
  return stable
}

/** Combines scoped rows with host-aware ignore checks while retaining worktree-relative Git query paths. */
export function useFileExplorerVisibleRowProjection(
  activeWorktreeId: string | null,
  worktreePath: string | null,
  dirCache: Record<string, DirCache>,
  expanded: Set<string>,
  activeRepoSupportsGit: boolean,
  showDotfiles: boolean,
  displayRootPath: string | null = worktreePath,
  compactFoldersStopPath: string | null = null
): {
  rowProjection: FileExplorerRowProjection
  ignoredByRelativePath: Set<string>
  showGitIgnoredFiles: boolean
  toggleGitIgnoredFiles: () => void
} {
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const showGitIgnoredFiles = settings?.showGitIgnoredFiles ?? true
  const compactFolders = settings?.fileExplorerCompactFolders === true
  const compactStopPath = compactFolders ? compactFoldersStopPath : null
  const rebuiltRelativePaths = useMemo(
    () =>
      activeRepoSupportsGit
        ? getFileExplorerIgnoredQueryRelativePaths(
            { dirCache, expanded, worktreePath, displayRootPath },
            showDotfiles
          )
        : EMPTY_RELATIVE_PATHS,
    [activeRepoSupportsGit, dirCache, expanded, showDotfiles, worktreePath, displayRootPath]
  )
  const relativePaths = useContentStableRelativePaths(rebuiltRelativePaths)
  const canLoadIgnoredPaths =
    activeRepoSupportsGit &&
    Boolean(activeWorktreeId) &&
    Boolean(worktreePath) &&
    relativePaths.length > 0
  const effectiveIgnoredPaths = useFileExplorerIgnoredPaths({
    activeWorktreeId,
    canLoadIgnoredPaths,
    relativePaths,
    shouldDebounceIgnoredQuery: false,
    worktreePath
  })
  const ignoredSet = useMemo(
    () => buildIgnoredSet(effectiveIgnoredPaths, worktreePath),
    [effectiveIgnoredPaths, worktreePath]
  )
  const rowProjection = useMemo(
    () =>
      createVisibleFileExplorerRowProjection(
        { dirCache, expanded, worktreePath, displayRootPath },
        {
          ignoredSet,
          showDotfiles,
          showGitIgnoredFiles,
          compactFolders,
          compactFoldersStopPath: compactStopPath
        }
      ),
    [
      dirCache,
      expanded,
      ignoredSet,
      showDotfiles,
      showGitIgnoredFiles,
      compactFolders,
      compactStopPath,
      worktreePath,
      displayRootPath
    ]
  )
  const ignoredByRelativePath = useMemo(
    () => (showGitIgnoredFiles ? ignoredSet : new Set<string>()),
    [ignoredSet, showGitIgnoredFiles]
  )
  const toggleGitIgnoredFiles = useCallback(() => {
    void updateSettings({ showGitIgnoredFiles: !showGitIgnoredFiles })
  }, [showGitIgnoredFiles, updateSettings])

  return {
    rowProjection,
    ignoredByRelativePath,
    showGitIgnoredFiles,
    toggleGitIgnoredFiles
  }
}
