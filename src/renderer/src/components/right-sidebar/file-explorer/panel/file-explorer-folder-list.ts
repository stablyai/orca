import { getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { isWindowsAbsolutePathLike } from '../../../../../../shared/file-access/cross-platform-path'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import type {
  DirEntryCursor,
  DirEntryPage
} from '../../../../../../shared/file-listing/file-dir-page'
import {
  isDotfileRelativePath,
  shouldIncludeFileExplorerEntry
} from '../tree/file-explorer-entries'

const MAX_FOLDERS = 10_000
const READ_BATCH_SIZE = 8

type FolderReadBudget = { remaining: number }

function isListedFolderName(name: string, windowsPaths: boolean): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\0') &&
    !(windowsPaths && name.includes('\\'))
  )
}

/**
 * Pages of a folder are sorted with directories first, so the first file ends the directory run.
 * Later pages are files and are not read.
 */
export async function readListedFolderEntries(
  readPage: (
    after: DirEntryCursor | undefined
  ) => Promise<Pick<DirEntryPage, 'entries' | 'hasMore'>>,
  signal: AbortSignal,
  budget: FolderReadBudget = { remaining: MAX_FOLDERS }
): Promise<DirEntry[]> {
  const entries: DirEntry[] = []
  let after: DirEntryCursor | undefined
  do {
    signal.throwIfAborted()
    if (budget.remaining === 0) {
      break
    }
    const page = await readPage(after)
    let reachedFile = false
    for (const entry of page.entries) {
      if (!entry.isDirectory) {
        reachedFile = true
        break
      }
      if (budget.remaining === 0) {
        break
      }
      budget.remaining--
      entries.push(entry)
    }
    const last = page.entries.at(-1)
    after =
      !reachedFile && page.hasMore && last
        ? { name: last.name, isDirectory: last.isDirectory }
        : undefined
  } while (after)
  return entries
}

/**
 * Every directory under `rootPath`, including empty ones. File listings omit them on every host.
 * Symlinks are skipped so a link back to a parent cannot cycle. Ignored paths are dropped before
 * descent when `filterIgnored` is set.
 */
export async function listFileExplorerFolders({
  worktreePath,
  rootPath,
  showDotfiles,
  signal,
  readDirectory,
  filterIgnored
}: {
  worktreePath: string
  rootPath: string
  showDotfiles: boolean
  signal: AbortSignal
  readDirectory: (path: string, budget: FolderReadBudget) => Promise<readonly DirEntry[]>
  filterIgnored?: (paths: string[]) => Promise<string[]>
}): Promise<{ paths: string[]; truncated: boolean }> {
  const relativeRoot = getRelativePathInsideRoot(rootPath, worktreePath)
  if (relativeRoot === null) {
    return { paths: [], truncated: false }
  }

  const windowsPaths = isWindowsAbsolutePathLike(worktreePath)
  const paths: string[] = []
  const seen = new Set<string>([relativeRoot])
  let frontier = [relativeRoot]
  // Count directories before filtering, across all concurrent readers and pages.
  const budget = { remaining: MAX_FOLDERS }
  let truncated = false

  while (frontier.length > 0 && paths.length < MAX_FOLDERS) {
    const next: string[] = []
    for (
      let offset = 0;
      offset < frontier.length && paths.length < MAX_FOLDERS && budget.remaining > 0;
      offset += READ_BATCH_SIZE
    ) {
      signal.throwIfAborted()
      const batch = frontier.slice(offset, offset + READ_BATCH_SIZE)
      const results = await Promise.all(
        batch.map(async (parent) => {
          try {
            return {
              parent,
              entries: await readDirectory(joinPath(worktreePath, parent), budget)
            }
          } catch (error) {
            return { parent, error }
          }
        })
      )
      signal.throwIfAborted()

      const children: string[] = []
      for (const result of results) {
        if ('error' in result) {
          // The scope root failing means the walk has nothing true to say. A child can still fail.
          if (result.parent === relativeRoot) {
            throw result.error
          }
          truncated = true
          continue
        }
        for (const entry of result.entries) {
          const { name } = entry
          if (
            !entry.isDirectory ||
            entry.isSymlink ||
            !shouldIncludeFileExplorerEntry(entry) ||
            // Why: the tree lists node_modules, but walking it would spend the whole folder budget.
            name === 'node_modules' ||
            !isListedFolderName(name, windowsPaths) ||
            (!showDotfiles && isDotfileRelativePath(name, worktreePath))
          ) {
            continue
          }
          const relativePath = result.parent ? `${result.parent}/${name}` : name
          if (seen.has(relativePath)) {
            continue
          }
          seen.add(relativePath)
          children.push(relativePath)
        }
      }

      const allowed = new Set(children)
      const included =
        filterIgnored && children.length > 0 ? await filterIgnored(children) : children
      signal.throwIfAborted()
      for (const child of included) {
        if (!allowed.has(child)) {
          continue
        }
        if (paths.length >= MAX_FOLDERS) {
          truncated = true
          break
        }
        paths.push(child)
        next.push(child)
      }
    }
    frontier = next
  }

  if (paths.length >= MAX_FOLDERS || budget.remaining === 0) {
    truncated = true
  }
  return { paths, truncated }
}
