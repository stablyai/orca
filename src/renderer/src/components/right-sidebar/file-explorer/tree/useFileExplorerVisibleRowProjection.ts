import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DEFAULT_FILE_EXPLORER_SORT_ORDER,
  sortExplorerEntries,
  type FileExplorerSortOrder
} from '../../../../../../shared/file-listing/file-explorer-sort'
import { isDotfileRelativePath } from './file-explorer-entries'
import type { DirCache, TreeNode } from './file-explorer-types'
import {
  createFileExplorerRowProjectionFromParts,
  type VisibleExplorerRow,
  type FileExplorerRowProjection
} from './file-explorer-row-projection'
import {
  buildIgnoredSet,
  isPathIgnored
} from '../../../../../../shared/git/status/git-path-decoration'
import { useFileExplorerIgnoredPaths } from './use-file-explorer-ignored-paths'
import { appStoreActions } from '@/store/actions'

const EMPTY_RELATIVE_PATHS: string[] = []
const MAX_COMPACT_FOLDERS = 3
const MAX_COMPACT_NAME_LENGTH = 18

type VisibleFileExplorerRowProjectionOptions = {
  compactFolders: boolean
  editingPath?: string
  ignoredSet: Set<string>
  showDotfiles: boolean
  showGitIgnoredFiles: boolean
  sortOrder?: FileExplorerSortOrder
}

type VisibleFileExplorerRowProjectionInput = {
  dirCache: Record<string, DirCache>
  expanded: Set<string>
  worktreePath: string | null
  displayRootPath?: string | null
}

/** Git cannot answer for folder workspaces or submodules, so node_modules is hidden by name. */
function withoutNodeModules(dirCache: Record<string, DirCache>): Record<string, DirCache> {
  return Object.fromEntries(
    Object.entries(dirCache).map(([dirPath, dir]) => [
      dirPath,
      { ...dir, children: dir.children.filter((row) => row.name !== 'node_modules') }
    ])
  )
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
      // Git rejects the whole batch for one path beyond a link.
      if (row.isDirectory && !row.isSymlink && expanded.has(row.path)) {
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
  const visibleFlatRows: VisibleExplorerRow[] = []
  const compactedLevels = new Map<string, number>()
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

  const sortOrder = options.sortOrder ?? DEFAULT_FILE_EXPLORER_SORT_ORDER
  const visitChildren = (parentPath: string, levels: number): void => {
    const cached = dirCache[parentPath]
    if (!cached?.children) {
      return
    }
    const orderedChildren = sortExplorerEntries(cached.children, sortOrder)
    for (const row of orderedChildren) {
      if (shouldHideRow(row)) {
        continue
      }
      rowsByPath.set(row.path, row)
      if (!row.isDirectory) {
        visibleFlatRows.push(row)
        continue
      }

      let tail = row
      let segments: TreeNode[] | undefined
      let nameLength = row.name.length
      // Bound both the number of targets in a narrow row and work per virtual item.
      while (
        options.compactFolders &&
        expanded.has(tail.path) &&
        !tail.isSymlink &&
        tail.path !== options.editingPath &&
        (segments?.length ?? 1) < MAX_COMPACT_FOLDERS
      ) {
        const listing = dirCache[tail.path]
        if (!listing || listing.more || listing.error || listing.children.length !== 1) {
          break
        }
        const child = listing.children[0]
        if (
          !child.isDirectory ||
          child.isSymlink ||
          nameLength + child.name.length > MAX_COMPACT_NAME_LENGTH ||
          child.path === options.editingPath ||
          shouldHideRow(child)
        ) {
          break
        }
        nameLength += child.name.length
        segments ??= [row]
        segments.push(child)
        rowsByPath.set(child.path, child)
        tail = child
      }

      const hidden = levels + (segments ? segments.length - 1 : 0)
      if (hidden) {
        compactedLevels.set(tail.path, hidden)
      }
      visibleFlatRows.push(segments ? { ...tail, segments } : tail)
      if (expanded.has(tail.path)) {
        visitChildren(tail.path, hidden)
      }
    }
  }
  if (displayRootPath) {
    visitChildren(displayRootPath, 0)
  }

  return createFileExplorerRowProjectionFromParts(visibleFlatRows, rowsByPath, compactedLevels)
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
  listedDirCache: Record<string, DirCache>,
  expanded: Set<string>,
  activeRepoSupportsGit: boolean,
  showDotfiles: boolean,
  displayRootPath: string | null = worktreePath,
  compactFolders = true,
  editingPath?: string,
  sortOrder: FileExplorerSortOrder = DEFAULT_FILE_EXPLORER_SORT_ORDER
): {
  rowProjection: FileExplorerRowProjection
  ignoredByRelativePath: Set<string>
  showGitIgnoredFiles: boolean
  toggleGitIgnoredFiles: () => void
} {
  const showGitIgnoredFiles = useAppStoreKey(
    'settings',
    (settings) => settings?.showGitIgnoredFiles ?? true
  )
  const updateSettings = appStoreActions.updateSettings
  const dirCache = useMemo(
    () => (showGitIgnoredFiles ? listedDirCache : withoutNodeModules(listedDirCache)),
    [listedDirCache, showGitIgnoredFiles]
  )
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
          compactFolders,
          editingPath,
          ignoredSet,
          showDotfiles,
          showGitIgnoredFiles,
          sortOrder
        }
      ),
    [
      dirCache,
      expanded,
      ignoredSet,
      compactFolders,
      editingPath,
      showDotfiles,
      showGitIgnoredFiles,
      worktreePath,
      displayRootPath,
      sortOrder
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
