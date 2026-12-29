import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { FILE_EXPLORER_FULL_ROOT } from '../../../../../../shared/file-listing/file-explorer-display-root'
import { splitPathSegments } from '../../../../../../shared/file-access/cross-platform-path'
import { shouldIncludeFileExplorerEntry } from '../tree/file-explorer-entries'

export type ExplorerRootOption = { value: string; label: string }

/** Returns deduplicated safe sparse-directory choices plus full root, or null when scoping is unavailable. */
export function getExplorerDisplayRootOptions(
  worktree: {
    isSparse?: boolean
    sparseDirectories?: string[]
  } | null,
  t: Translate = translate
): ExplorerRootOption[] | null {
  if (!worktree?.isSparse) {
    return null
  }
  const dirs = [
    ...new Set(
      (worktree.sparseDirectories ?? [])
        .filter(
          (dir) =>
            Boolean(dir) &&
            !/^[\\/]|^[A-Za-z]:/.test(dir) &&
            !splitPathSegments(dir).some((part) => part === '..' || part === '.')
        )
        .map((dir) => splitPathSegments(dir).join('/'))
    )
  ].filter(Boolean)
  return dirs.length
    ? [
        {
          value: FILE_EXPLORER_FULL_ROOT,
          label: t('fileExplorer.root.full', 'Repository root')
        },
        ...dirs.map((dir) => ({ value: dir, label: dir }))
      ]
    : null
}

/** Focuses a sole sparse directory; multiple directories retain repository context unless explicitly scoped. */
export function resolveExplorerDisplayRootChoice(
  options: ExplorerRootOption[] | null,
  saved?: string
): string {
  return options?.some((option) => option.value === saved)
    ? saved!
    : options?.length === 2
      ? options[1].value
      : FILE_EXPLORER_FULL_ROOT
}

/** Resolves a display choice against the actual workspace root; the full-root sentinel leaves that root intact. */
export function getExplorerDisplayRootPath(
  worktreePath: string | null,
  choice: string
): string | null {
  return worktreePath && choice !== FILE_EXPLORER_FULL_ROOT
    ? joinPath(worktreePath, choice)
    : worktreePath
}

/** Returns the ancestor depth to subtract from cached row indentation, without rebasing file identities. */
export function getExplorerDisplayDepth(
  worktreePath: string | null,
  displayRootPath: string | null
): number {
  const relative = displayRootPath ? getRelativePathInsideRoot(displayRootPath, worktreePath) : null
  return relative ? splitPathSegments(relative, worktreePath).length : 0
}

export function isExplorerDirectoryVisible(
  path: string,
  expanded: ReadonlySet<string>,
  displayRootPath: string | null,
  worktreePath: string | null
): boolean {
  if (path === displayRootPath) {
    return true
  }
  if (!expanded.has(path)) {
    return false
  }
  const scoped = getRelativePathInsideRoot(path, displayRootPath)
  const root = scoped === null ? worktreePath : displayRootPath
  const relative = scoped ?? getRelativePathInsideRoot(path, worktreePath)
  if (!root || relative === null) {
    return false
  }
  let parent = root
  const segments = splitPathSegments(relative, root)
  return segments.every((name, index) => {
    if (!shouldIncludeFileExplorerEntry({ name, isDirectory: true, isSymlink: false })) {
      return false
    }
    parent = joinPath(parent, name)
    return index === segments.length - 1 || expanded.has(parent)
  })
}

/** Includes the displayed root for loading and refresh without persisting it as a user-expanded folder. */
export function getExplorerEffectiveExpanded(
  expanded: Set<string>,
  displayRootPath: string | null,
  worktreePath: string | null
): Set<string> {
  // Keep descendants in the saved expansion, but let full refresh mark their listings stale
  // until the user opens the collapsed ancestor. A scoped root is visible in its own right.
  const effective = new Set<string>()
  for (const path of expanded) {
    if (isExplorerDirectoryVisible(path, expanded, displayRootPath, worktreePath)) {
      effective.add(path)
    }
  }
  if (displayRootPath) {
    effective.add(displayRootPath)
  }
  return effective.size === expanded.size && (!displayRootPath || expanded.has(displayRootPath))
    ? expanded
    : effective
}
