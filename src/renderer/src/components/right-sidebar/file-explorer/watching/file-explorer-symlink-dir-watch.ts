import { useCallback, useEffect, useMemo, useRef } from 'react'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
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

/** Lists the expanded links small enough for their own watch, and asks again when a change may have repointed one. */
class ExpandedLinkChecks {
  private links: readonly { path: string; key: string }[] = []
  private readonly watchable = new Map<string, boolean>()
  /** Links to ask about; true when only a new target needs a scan, false for a just expanded link. */
  private readonly due = new Map<string, boolean>()
  private asking = false
  private disposed = false

  constructor(
    private readonly worktreeId: string,
    private readonly rootPath: string
  ) {}

  sync(paths: readonly string[]): void {
    this.links = paths.map((path) => ({ path, key: normalizeRuntimePathForComparison(path) }))
    const expanded = new Set(paths)
    for (const path of this.watchable.keys()) {
      if (!expanded.has(path)) {
        this.watchable.delete(path)
        this.due.delete(path)
      }
    }
    for (const path of paths) {
      if (!this.watchable.has(path)) {
        this.watchable.set(path, false)
        this.due.set(path, false)
      }
    }
    this.publish()
    void this.askDue()
  }

  /** A link keeps its last answer meanwhile, so the resync after an ordinary repoint still reaches the Explorer. */
  recheckNamedBy({ events, linkTooLarge }: FsChangedPayload): void {
    if (this.links.length === 0) {
      return
    }
    for (const { absolutePath } of events) {
      // An overflow names the watched root, a parent of every link it may have lost.
      const key = normalizeRuntimePathForComparison(absolutePath)
      const below = key.endsWith('/') ? key : `${key}/`
      for (const link of this.links) {
        if (linkTooLarge && link.key === key) {
          this.watchable.set(link.path, false)
          this.publish()
        } else if (link.key === key || link.key.startsWith(below)) {
          this.due.set(link.path, this.due.get(link.path) ?? true)
        }
      }
    }
    void this.askDue()
  }

  dispose(): void {
    this.disposed = true
    setExplorerLinkedFolders(this.worktreeId, [])
  }

  /** One link at a time: on Linux an answer for a new target reads the linked tree, and changes can arrive faster than that. */
  private async askDue(): Promise<void> {
    if (this.asking) {
      return
    }
    this.asking = true
    // Also visits links that become due during the loop.
    for (const [path, onlyIfRepointed] of this.due) {
      this.due.delete(path)
      const answer = await window.api.fs
        .canWatchLinkedFolder({ rootPath: this.rootPath, path, onlyIfRepointed })
        .catch(() => false)
      if (this.disposed) {
        return
      }
      if (this.watchable.has(path)) {
        this.watchable.set(path, answer)
      }
      this.publish()
    }
    this.asking = false
  }

  private publish(): void {
    if (!this.disposed) {
      setExplorerLinkedFolders(
        this.worktreeId,
        this.links.filter(({ path }) => this.watchable.get(path)).map(({ path }) => path)
      )
    }
  }
}

/** The worktree's recursive watch never enters a symlinked folder, so expanded ones ask for their own. Returns the callback that takes each payload the Explorer receives. */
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
}): (payload: FsChangedPayload) => void {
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
  const checksRef = useRef<ExpandedLinkChecks | null>(null)

  useEffect(() => {
    if (!worktreeId || !localWorktreePath) {
      return
    }
    const checks = new ExpandedLinkChecks(worktreeId, localWorktreePath)
    checksRef.current = checks
    return () => {
      checksRef.current = null
      checks.dispose()
    }
  }, [worktreeId, localWorktreePath])

  useEffect(() => {
    checksRef.current?.sync(JSON.parse(linksKey))
  }, [worktreeId, localWorktreePath, linksKey])

  return useCallback((payload) => checksRef.current?.recheckNamedBy(payload), [])
}
