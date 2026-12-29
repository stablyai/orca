import type { DirCache } from '@/lib/files/explorer/file-explorer-types'

/** Overflow invalidates collapsed cached listings too; mark them stale so re-expansion rereads instead of showing old children. */
export function collectStaleDirCachePaths(
  cache: Record<string, DirCache>,
  worktreePath: string,
  expanded: Set<string>
): string[] {
  return Object.keys(cache).filter((dirPath) => dirPath !== worktreePath && !expanded.has(dirPath))
}

export type ExpandedDirLoadDecision = 'skip' | 'load' | 'reload'

/** Choose first/forced/no read; callers must first skip reads already tracked by the separate loading set. */
export function decideExpandedDirLoad(
  cached: DirCache | undefined,
  stale: boolean
): ExpandedDirLoadDecision {
  if (!cached?.children.length) {
    return 'load'
  }
  return stale ? 'reload' : 'skip'
}

export function markFileExplorerRefreshStaleDirs(
  staleDirs: Map<string, symbol>,
  dirCache: Record<string, DirCache>,
  worktreePath: string,
  expanded: Set<string>
): void {
  // Union old marks in case supersession skipped a read, and prune marks with no cache entry.
  for (const dirPath of staleDirs.keys()) {
    if (dirCache[dirPath] === undefined) {
      staleDirs.delete(dirPath)
    }
  }
  for (const dirPath of collectStaleDirCachePaths(dirCache, worktreePath, expanded)) {
    staleDirs.set(dirPath, Symbol())
  }
}
