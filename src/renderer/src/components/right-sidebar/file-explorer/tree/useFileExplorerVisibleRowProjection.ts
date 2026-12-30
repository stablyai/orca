import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isDotfileRelativePath } from '#shared/file-access/cross-platform-path'
import {
  createFileExplorerExclusionMatcher,
  isFileExplorerPathExcluded,
  type FileExplorerExclusionMatcher
} from './file-explorer-exclusions'
import type { DirCache, TreeNode } from '@/lib/files/explorer/file-explorer-types'
import {
  createFileExplorerRowProjectionFromParts,
  type VisibleExplorerRow,
  type FileExplorerRowProjection
} from './file-explorer-row-projection'
import {
  buildIgnoredSet,
  isPathIgnored
} from '../../../../../../shared/git/status/git-path-decoration'
import {
  relativePathListsEqual,
  useFileExplorerIgnoredPaths
} from './use-file-explorer-ignored-paths'
import { appStoreActions } from '@/store/actions'

const EMPTY_RELATIVE_PATHS: string[] = []
const MAX_COMPACT_FOLDERS = 3
const MAX_COMPACT_NAME_LENGTH = 18

type VisibleFileExplorerRowProjectionOptions = {
  compactFolders: boolean
  editingPath?: string
  ignoredSet: Set<string>
  isExcluded?: FileExplorerExclusionMatcher
  showDotfiles: boolean
  showGitIgnoredFiles: boolean
}

type VisibleFileExplorerRowProjectionInput = {
  dirCache: Record<string, DirCache>
  expanded: Set<string>
  worktreePath: string | null
  displayRootPath?: string | null
}

const childrenWithoutNodeModules = new WeakMap<TreeNode[], TreeNode[]>()

// Git cannot answer for folder workspaces or submodules. Only inspect listings we visit.
function listedChildren(children: TreeNode[], showGitIgnoredFiles: boolean): TreeNode[] {
  if (showGitIgnoredFiles) {
    return children
  }
  const cached = childrenWithoutNodeModules.get(children)
  if (cached) {
    return cached
  }
  const filtered = children.filter((row) => row.name !== 'node_modules')
  const visible = filtered.length === children.length ? children : filtered
  childrenWithoutNodeModules.set(children, visible)
  return visible
}

/** Collects worktree-relative paths beneath the displayed root, respecting expanded folders and dotfile visibility. */
export function getFileExplorerIgnoredQueryRelativePaths(
  input: VisibleFileExplorerRowProjectionInput,
  showDotfiles: boolean,
  showGitIgnoredFiles = true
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
    for (const row of listedChildren(cached.children, showGitIgnoredFiles)) {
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
  const pageEnds = new Map<string, number>()
  const rowsByPath = new Map<string, TreeNode>()
  if (!worktreePath) {
    return createFileExplorerRowProjectionFromParts(visibleFlatRows, rowsByPath)
  }
  const shouldHideRow = (row: TreeNode): boolean => {
    if (!options.showDotfiles && isDotfileRelativePath(row.relativePath, worktreePath)) {
      return true
    }
    if (options.isExcluded?.(row)) {
      return true
    }
    return !options.showGitIgnoredFiles && isPathIgnored(options.ignoredSet, row.relativePath)
  }

  const visitChildren = (parentPath: string, levels: number): void => {
    const cached = dirCache[parentPath]
    if (!cached?.children) {
      return
    }
    let lastChildIndex = -1
    let pageHasVisibleRow = false
    for (const row of listedChildren(cached.children, options.showGitIgnoredFiles)) {
      if (shouldHideRow(row)) {
        continue
      }
      lastChildIndex = visibleFlatRows.length
      pageHasVisibleRow ||= !cached.lastPagePaths || cached.lastPagePaths.has(row.path)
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
        if (!listing || listing.more || listing.error) {
          break
        }
        const children = listedChildren(listing.children, options.showGitIgnoredFiles)
        if (children.length !== 1) {
          break
        }
        const child = children[0]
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
    if (cached.more) {
      pageEnds.set(parentPath, pageHasVisibleRow ? lastChildIndex : -1)
    }
  }
  if (
    displayRootPath &&
    !isFileExplorerPathExcluded(displayRootPath, worktreePath, options.isExcluded)
  ) {
    visitChildren(displayRootPath, 0)
  }

  return createFileExplorerRowProjectionFromParts(
    visibleFlatRows,
    rowsByPath,
    compactedLevels,
    pageEnds
  )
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
  compactFolders = true,
  editingPath?: string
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
  const excludePatterns = useAppStoreKey(
    'settings',
    (settings) => settings?.fileExplorerExcludePatterns ?? ''
  )
  const isExcluded = useMemo(
    () => createFileExplorerExclusionMatcher(excludePatterns, worktreePath),
    [excludePatterns, worktreePath]
  )
  const updateSettings = appStoreActions.updateSettings
  const rebuiltRelativePaths = useMemo(
    () =>
      activeRepoSupportsGit
        ? getFileExplorerIgnoredQueryRelativePaths(
            { dirCache, expanded, worktreePath, displayRootPath },
            showDotfiles,
            showGitIgnoredFiles
          )
        : EMPTY_RELATIVE_PATHS,
    [
      activeRepoSupportsGit,
      dirCache,
      expanded,
      showDotfiles,
      showGitIgnoredFiles,
      worktreePath,
      displayRootPath
    ]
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
          isExcluded,
          showDotfiles,
          showGitIgnoredFiles
        }
      ),
    [
      dirCache,
      expanded,
      ignoredSet,
      isExcluded,
      compactFolders,
      editingPath,
      showDotfiles,
      showGitIgnoredFiles,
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
