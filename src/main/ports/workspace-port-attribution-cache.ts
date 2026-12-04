import type { NormalizedWorkspacePortProbe } from './local-workspace-port-scan-state'
import { WorkspacePortPathIndex } from './workspace-port-path-index'

const REALPATH_CACHE_TTL_MS = 60_000
const MAX_REALPATH_CACHE_ENTRIES = 4_096

const resolvedRealpathCache = new Map<string, { resolved: string; expiresAt: number }>()
let cachedPathIndex: {
  probes: readonly NormalizedWorkspacePortProbe[]
  index: WorkspacePortPathIndex
} | null = null

export function readCachedWorkspaceRealpath(root: string, now: number): string | undefined {
  const entry = resolvedRealpathCache.get(root)
  if (!entry || entry.expiresAt <= now) {
    if (entry) {
      resolvedRealpathCache.delete(root)
    }
    return undefined
  }
  return entry.resolved
}

export function writeCachedWorkspaceRealpath(root: string, resolved: string, now: number): void {
  if (resolvedRealpathCache.has(root)) {
    resolvedRealpathCache.delete(root)
  } else if (resolvedRealpathCache.size >= MAX_REALPATH_CACHE_ENTRIES) {
    const oldestKey = resolvedRealpathCache.keys().next().value
    if (oldestKey !== undefined) {
      resolvedRealpathCache.delete(oldestKey)
    }
  }
  resolvedRealpathCache.set(root, { resolved, expiresAt: now + REALPATH_CACHE_TTL_MS })
}

function sameNormalizedProbes(
  previous: readonly NormalizedWorkspacePortProbe[],
  next: readonly NormalizedWorkspacePortProbe[]
): boolean {
  return (
    previous === next ||
    (previous.length === next.length &&
      previous.every(
        (a, i) =>
          a.normalizedPath === next[i].normalizedPath &&
          a.worktree.id === next[i].worktree.id &&
          a.worktree.repoId === next[i].worktree.repoId &&
          a.worktree.displayName === next[i].worktree.displayName &&
          a.worktree.path === next[i].worktree.path
      ))
  )
}

export function getOrCreateWorkspacePortPathIndex(
  worktrees: readonly NormalizedWorkspacePortProbe[]
): WorkspacePortPathIndex {
  if (cachedPathIndex && sameNormalizedProbes(cachedPathIndex.probes, worktrees)) {
    return cachedPathIndex.index
  }
  const index = new WorkspacePortPathIndex(worktrees)
  cachedPathIndex = { probes: worktrees, index }
  return index
}
