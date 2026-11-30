import { WorkspacePortPathIndex } from './workspace-port-path-index'
import type { NormalizedWorkspacePortProbe } from './local-workspace-port-scan-state'

const REALPATH_CACHE_TTL_MS = 60_000
const MAX_REALPATH_CACHE_ENTRIES = 4_096

const resolvedRealpathCache = new Map<string, { resolved: string; expiresAt: number }>()
let cachedPathIndex: {
  probes: readonly NormalizedWorkspacePortProbe[]
  index: WorkspacePortPathIndex
} | null = null

export function clearWorkspacePortAttributionCachesForTests(): void {
  resolvedRealpathCache.clear()
  cachedPathIndex = null
}

export function readCachedWorkspaceRealpath(root: string, now: number): string | undefined {
  const entry = resolvedRealpathCache.get(root)
  if (!entry) {
    return undefined
  }
  if (entry.expiresAt <= now) {
    resolvedRealpathCache.delete(root)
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

function sameProbeList(
  previous: readonly NormalizedWorkspacePortProbe[],
  next: readonly NormalizedWorkspacePortProbe[]
): boolean {
  if (previous === next) {
    return true
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i]
    const b = next[i]
    if (
      a.normalizedPath !== b.normalizedPath ||
      a.worktree.id !== b.worktree.id ||
      a.worktree.repoId !== b.worktree.repoId ||
      a.worktree.displayName !== b.worktree.displayName ||
      a.worktree.path !== b.worktree.path
    ) {
      return false
    }
  }
  return true
}

export function getOrCreateWorkspacePortPathIndex(
  worktrees: readonly NormalizedWorkspacePortProbe[]
): WorkspacePortPathIndex {
  if (cachedPathIndex && sameProbeList(cachedPathIndex.probes, worktrees)) {
    return cachedPathIndex.index
  }
  const index = new WorkspacePortPathIndex(worktrees)
  cachedPathIndex = { probes: worktrees, index }
  return index
}
