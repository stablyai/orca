import { useEffect, useMemo, useRef } from 'react'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { isCoveredByRecursiveWatch } from '@/lib/editor/external-changes/watching/editor-external-watch-symlink-coverage'
import { setExplorerLinkedFolders } from '@/lib/editor/external-changes/watching/explorer-linked-folders'

/** Expanded symlinked folders shown below `shownRoot`. */
export function selectExpandedSymlinkDirPaths(
  dirCache: Readonly<Record<string, DirCache>>,
  expanded: ReadonlySet<string>,
  shownRoot: string
): string[] {
  const links: string[] = []
  const shownDirs = expanded.size > 0 ? [shownRoot] : []
  for (const dirPath of shownDirs) {
    for (const child of dirCache[dirPath]?.children ?? []) {
      if (expanded.has(child.path)) {
        shownDirs.push(child.path)
        if (child.isSymlink) {
          links.push(child.path)
        }
      }
    }
  }
  return links
}

/** The worktree's recursive watch never enters a symlinked folder, so expanded ones ask for their own. */
export function useFileExplorerSymlinkDirWatch({
  worktreeId,
  localWorktreePath,
  displayRootPath,
  dirCache,
  expanded
}: {
  worktreeId: string | null
  /** Null for SSH and runtime workspaces, whose hosts keep their single watch. */
  localWorktreePath: string | null
  displayRootPath: string | null
  dirCache: Readonly<Record<string, DirCache>>
  expanded: ReadonlySet<string>
}): void {
  const linksKey = useMemo(() => {
    // Why not WSL: its poll does not follow a symlinked root.
    if (!localWorktreePath || isWslUncPath(localWorktreePath)) {
      return '[]'
    }
    const links = selectExpandedSymlinkDirPaths(
      dirCache,
      expanded,
      displayRootPath ?? localWorktreePath
    )
    // Why: a plain folder the worktree watch skips, such as node_modules, gets no live updates either.
    return JSON.stringify(
      links.filter((path) => isCoveredByRecursiveWatch(path, localWorktreePath))
    )
  }, [dirCache, expanded, displayRootPath, localWorktreePath])
  const checksRef = useRef(new Map<string, Promise<boolean>>())

  useEffect(() => {
    if (!worktreeId || !localWorktreePath) {
      return
    }
    const links: string[] = JSON.parse(linksKey)
    const previousChecks = checksRef.current
    const checks = new Map(
      links.map((path) => [
        path,
        previousChecks.get(path) ??
          window.api.fs
            .canWatchLinkedFolder({ rootPath: localWorktreePath, path })
            .catch(() => false)
      ])
    )
    checksRef.current = checks
    let superseded = false
    void Promise.all(checks.values()).then((watchable) => {
      if (!superseded) {
        setExplorerLinkedFolders(
          worktreeId,
          links.filter((_, index) => watchable[index])
        )
      }
    })
    return () => {
      superseded = true
    }
  }, [worktreeId, localWorktreePath, linksKey])

  useEffect(() => {
    if (!worktreeId || !localWorktreePath) {
      return
    }
    return () => {
      checksRef.current = new Map()
      setExplorerLinkedFolders(worktreeId, [])
    }
  }, [worktreeId, localWorktreePath])
}
